"""Reading and atomic writing of the YAML config file.

Design choices:

- The store keeps the user's text verbatim. It never re-serializes, so
  comments and ordering survive. (The models normalize whitespace on read,
  but the file keeps the original text.)
- Only text that passed ``validate_config`` is ever written, so the current
  file is always the last valid version. Before replacing it, that version is
  copied to ``config.yaml.bak`` (a sibling with a ``.bak`` suffix, so it
  stays on the same filesystem and is easy to spot and restore by hand).
- Writing text identical to the current file is a no-op: the backup is not
  rotated, so it keeps the previous *different* version.
- Every file replacement goes through a temp file in the same directory
  (required for ``os.replace`` to be atomic), flushed and fsynced first.
  The directory is fsynced afterwards on a best-effort basis.
- The mode of an existing config file is kept. A new file gets 0o644; it
  holds no secrets (device ids only, never ``local_key``).
"""

import contextlib
import os
import tempfile
from collections.abc import Sequence
from pathlib import Path

from smarthouse.config.consistency import ValidationResult, validate_config
from smarthouse.settings import Settings

CONFIG_FILENAME = "config.yaml"
BACKUP_SUFFIX = ".bak"
_NEW_FILE_MODE = 0o644


class ConfigStore:
    def __init__(self, path: Path) -> None:
        self.path = path
        self.backup_path = path.with_name(path.name + BACKUP_SUFFIX)

    @classmethod
    def from_settings(cls, settings: Settings) -> "ConfigStore":
        return cls(settings.data_dir / CONFIG_FILENAME)

    def read_text(self) -> str | None:
        """The file text exactly as stored, or None if it does not exist."""
        try:
            return self.path.read_bytes().decode("utf-8")
        except FileNotFoundError:
            return None

    def load(self, known_devices: Sequence[str]) -> ValidationResult | None:
        """Validate the stored file. None when there is no file yet."""
        text = self.read_text()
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
        self.path.parent.mkdir(parents=True, exist_ok=True)
        try:
            current = self.path.read_bytes()
        except FileNotFoundError:
            current = None

        if current == data:
            return result
        if current is not None:
            self._replace(self.backup_path, current, self.path.stat().st_mode)
        mode = self.path.stat().st_mode if current is not None else _NEW_FILE_MODE
        self._replace(self.path, data, mode)
        return result

    def _replace(self, target: Path, data: bytes, mode: int) -> None:
        fd, tmp_name = tempfile.mkstemp(dir=target.parent, prefix=f".{target.name}.", suffix=".tmp")
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(data)
                handle.flush()
                os.fsync(handle.fileno())
            os.chmod(tmp_name, mode & 0o777)
            os.replace(tmp_name, target)
        except BaseException:
            with contextlib.suppress(FileNotFoundError):
                os.unlink(tmp_name)
            raise
        _fsync_dir(target.parent)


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
