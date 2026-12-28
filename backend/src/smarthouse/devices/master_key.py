"""The local master key that encrypts every ``local_key`` (ADR-04) and
the remembered Tuya Cloud credentials (ADR-17).

The key is a urlsafe-base64 Fernet key in a file next to the database. It is
created on first use with ``O_CREAT | O_EXCL`` (so two writers never both
create it) and forced to mode 600 with ``fchmod``, independent of the umask.

Loading fails loudly:

- ``MasterKeyPermissionError`` if the file grants any group/other bits;
- ``MasterKeyInvalidError`` if its content is not a Fernet key (for example a
  write interrupted by a crash: never silently replace it).

Error messages carry only the file path, never the key, and errors raised from
library exceptions drop the cause (``from None``) so no traceback can echo it.
"""

import os
import stat
from pathlib import Path

from cryptography.fernet import Fernet

from smarthouse.devices.errors import MasterKeyInvalidError, MasterKeyPermissionError

KEY_FILE_MODE = 0o600


def create_master_key(path: Path) -> bool:
    """Create the key file if it does not exist. Return True if this call created it."""
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, KEY_FILE_MODE)
    except FileExistsError:
        return False
    try:
        os.fchmod(fd, KEY_FILE_MODE)
        os.write(fd, Fernet.generate_key() + b"\n")
        os.fsync(fd)
    finally:
        os.close(fd)
    return True


def load_master_key(path: Path) -> Fernet:
    """Read and check the key file. Raises ``FileNotFoundError`` if it is missing."""
    fd = os.open(path, os.O_RDONLY)
    try:
        file_mode = stat.S_IMODE(os.fstat(fd).st_mode)
        if file_mode & 0o077:
            raise MasterKeyPermissionError(
                f"master key file {path} is too open (mode {file_mode:o}); "
                f"it must be {KEY_FILE_MODE:o}"
            )
        content = b""
        while chunk := os.read(fd, 4096):
            content += chunk
    finally:
        os.close(fd)
    try:
        return Fernet(content.strip())
    except ValueError:
        raise MasterKeyInvalidError(f"master key file {path} is malformed") from None
