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
- Single-process only: an in-process lock serializes writes, so the app must
  hold ONE ``ConfigStore`` instance and run one uvicorn worker.
- Non-UTF-8 content: ``read_text`` raises ``ConfigDecodeError`` (a
  ``ValueError``; callers such as the API should map it to a config error),
  while ``load`` reports it as a ``ConfigIssue``.
"""

import contextlib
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
