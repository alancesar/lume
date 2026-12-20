"""Reading and atomic writing of the YAML config file.

Design choices:

- The store keeps the user's text verbatim. It never re-serializes, so
  comments and ordering survive. (The models normalize whitespace on read,
  but the file keeps the original text.)
- Only text that passed ``validate_config`` is ever written through the
  store, but the file can still be edited by hand. So before replacing the
  current file it is copied to ``config.yaml.bak`` (a sibling with a ``.bak``
  suffix) only if it still parses with syntax and schema validation (known
  devices are not checked, since they change over time). Otherwise the
  existing backup is kept: the backup never holds text that does not parse.
- Writing text identical to the current file is a no-op: the backup is not
  rotated, so it keeps the previous *different* version.
- Every file replacement goes through a temp file in the same directory
  (required for ``os.replace`` to be atomic), flushed and fsynced first.
  The directory is fsynced afterwards on a best-effort basis.
- The backup is replaced before the config file. If the config step fails,
  the original config.yaml is intact but the backup may already have been
  rotated, losing only the older generation.
- A new file gets the process umask (``0o666 & ~umask``). An existing file
  keeps its mode, and the backup copies that mode.
- A symlinked config.yaml is resolved once at construction: writes update the
  link target (the link is kept) and the backup sits next to the target.
- ``create`` (the initial config, issue #35) never overwrites anything. Under
  the same lock as ``write`` it checks that no file exists, then writes a
  fsynced temp file and publishes it with ``os.link``, which fails if the
  target appeared meanwhile (a hand edit outside the process, say), unlike
  ``os.replace``. It never rotates the backup, and the temp file is always
  removed. Where the filesystem cannot hard-link (EPERM, ENOTSUP, EXDEV...),
  it falls back to ``open(O_CREAT | O_EXCL)`` and writes in place: still no
  clobber, but a crash mid-write can leave a partial new config.yaml (an
  existing file is never at risk). ``create`` then treats it as existing; it
  fails validation and a ``PUT`` replaces it. The new file mode follows the
  same umask rule as ``write``.
- Single-process only: an in-process lock serializes writes, so the app must
  hold ONE ``ConfigStore`` instance and run one uvicorn worker.
- Non-UTF-8 content: ``read_text`` raises ``ConfigDecodeError`` (a
  ``ValueError``; callers such as the API should map it to a config error),
  while ``load`` reports it as a ``ConfigIssue``.
"""

import contextlib
import errno
import os
import tempfile
import threading
from collections.abc import Sequence
from pathlib import Path

from smarthouse.config.consistency import ValidationResult, validate_config
from smarthouse.config.loader import (
    ConfigIssue,
    ConfigSchemaError,
    ConfigSyntaxError,
    load_with_positions,
)
from smarthouse.settings import Settings

CONFIG_FILENAME = "config.yaml"
BACKUP_SUFFIX = ".bak"

# os.link errors meaning "this filesystem cannot hard-link here", which trigger
# the O_EXCL fallback of ``create``. Anything else (EACCES, EIO...) propagates.
_LINK_UNSUPPORTED = frozenset(
    {errno.EPERM, errno.ENOTSUP, errno.EOPNOTSUPP, errno.EXDEV, errno.ENOSYS, errno.EMLINK}
)


class ConfigDecodeError(ValueError):
    """The stored file is not valid UTF-8."""

    def __init__(self, line: int, column: int) -> None:
        super().__init__("file is not valid UTF-8")
        self.line = line
        self.column = column


class ConfigStore:
    def __init__(self, path: Path) -> None:
        self.path = path
        self._target = path.resolve()
        self.backup_path = self._target.with_name(self._target.name + BACKUP_SUFFIX)
        self._lock = threading.Lock()

    @classmethod
    def from_settings(cls, settings: Settings) -> "ConfigStore":
        return cls(settings.data_dir / CONFIG_FILENAME)

    def read_text(self) -> str | None:
        """The file text exactly as stored, or None if it does not exist.

        Raises ``ConfigDecodeError`` if the bytes are not valid UTF-8.
        """
        snapshot = self._read_current()
        return None if snapshot is None else _decode(snapshot[0])

    def load(self, known_devices: Sequence[str]) -> ValidationResult | None:
        """Validate the stored file. None when there is no file yet.

        Never raises for content problems, including non-UTF-8 bytes.
        """
        try:
            text = self.read_text()
        except ConfigDecodeError as exc:
            issue = ConfigIssue((), exc.args[0], exc.line, exc.column)
            return ValidationResult(None, [issue])
        if text is None:
            return None
        return validate_config(text, known_devices)

    def write(self, text: str, known_devices: Sequence[str]) -> ValidationResult:
        """Validate and, only if there are no issues, atomically store ``text``.

        With issues nothing is touched. On an I/O failure the exception
        propagates, the original file stays intact and no temp file is left.
        """
        result = validate_config(text, known_devices)
        if result.issues:
            return result

        data = text.encode("utf-8")
        with self._lock:
            self._target.parent.mkdir(parents=True, exist_ok=True)
            snapshot = self._read_current()
            if snapshot is None:
                self._replace(self._target, data, _new_file_mode())
                return result
            current, mode = snapshot
            if current == data:
                return result
            if _parses(current):
                self._replace(self.backup_path, current, mode)
            self._replace(self._target, data, mode)
        return result

    def create(self, text: str, known_devices: Sequence[str]) -> bool:
        """Store ``text`` only if no config file exists. True if it was written.

        An existing file (valid or not) is never touched and no backup is
        rotated: the answer is False. ``text`` must pass ``validate_config``,
        otherwise ``ValueError`` (it is generated, so that is a bug). I/O
        errors propagate and no temp file is left. See the module docstring
        for how a file appearing concurrently is never clobbered.
        """
        data = text.encode("utf-8")
        with self._lock:
            if self._read_current() is not None:
                return False
            if validate_config(text, known_devices).issues:
                raise ValueError("generated config does not validate")
            self._target.parent.mkdir(parents=True, exist_ok=True)
            return self._create_exclusive(data, _new_file_mode())

    def _create_exclusive(self, data: bytes, mode: int) -> bool:
        target = self._target
        fd, tmp_name = tempfile.mkstemp(dir=target.parent, prefix=f".{target.name}.", suffix=".tmp")
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(data)
                handle.flush()
                os.fchmod(handle.fileno(), mode)
                os.fsync(handle.fileno())
            try:
                os.link(tmp_name, target)
            except FileExistsError:
                return False
            except OSError as exc:
                if exc.errno not in _LINK_UNSUPPORTED:
                    raise
                if not _create_in_place(target, data, mode):
                    return False
        finally:
            with contextlib.suppress(FileNotFoundError):
                os.unlink(tmp_name)
        _fsync_dir(target.parent)
        return True

    def _read_current(self) -> tuple[bytes, int] | None:
        """Raw bytes and mode of the config file from one open handle."""
        try:
            with open(self._target, "rb") as handle:
                return handle.read(), os.fstat(handle.fileno()).st_mode & 0o777
        except FileNotFoundError:
            return None

    def _replace(self, target: Path, data: bytes, mode: int) -> None:
        fd, tmp_name = tempfile.mkstemp(dir=target.parent, prefix=f".{target.name}.", suffix=".tmp")
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(data)
                handle.flush()
                os.fchmod(handle.fileno(), mode)
                os.fsync(handle.fileno())
            os.replace(tmp_name, target)
        except BaseException:
            with contextlib.suppress(FileNotFoundError):
                os.unlink(tmp_name)
            raise
        _fsync_dir(target.parent)


def _create_in_place(target: Path, data: bytes, mode: int) -> bool:
    """``O_CREAT | O_EXCL`` fallback for filesystems without hard links.

    False if the file exists. On a write error the partial file is removed.
    """
    try:
        fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    except FileExistsError:
        return False
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fchmod(handle.fileno(), mode)
            os.fsync(handle.fileno())
    except BaseException:
        with contextlib.suppress(FileNotFoundError):
            os.unlink(target)
        raise
    return True


def _decode(data: bytes) -> str:
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError as exc:
        before = data[: exc.start]
        line = before.count(b"\n") + 1
        column = exc.start - (before.rfind(b"\n") + 1) + 1
        raise ConfigDecodeError(line, column) from exc


def _parses(data: bytes) -> bool:
    """Syntax and schema validity only; known devices are deliberately ignored."""
    try:
        load_with_positions(_decode(data))
    except (ConfigDecodeError, ConfigSyntaxError, ConfigSchemaError):
        return False
    return True


def _new_file_mode() -> int:
    umask = os.umask(0)
    os.umask(umask)
    return 0o666 & ~umask


def _fsync_dir(directory: Path) -> None:
    """Persist the rename itself. Best effort: not every platform allows it."""
    try:
        fd = os.open(directory, os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(fd)
    except OSError:
        pass
    finally:
        os.close(fd)
