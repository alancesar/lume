"""SQLite storage of imported devices, with the ``local_key`` encrypted (ADR-04).

It also keeps the Tuya Cloud credentials, only when the owner asks for it (ADR-17).

Design choices:

- ``PRAGMA user_version`` marks the schema. Version 2 added ``devices.deleted_at`` and
  version 3 the ``cloud_credentials`` table; an older database is migrated in place on
  first access, under a write lock. A database with a newer version is refused.
- ``cloud_credentials`` has at most one row: the Access ID and Secret, each encrypted
  with the master key, and the region in plain text (not a secret). Forgetting or
  replacing them runs with ``secure_delete``, so the old ciphertext is overwritten in
  the file, not only unlinked. Forgetting does not need the master key.
- ``remove`` is logical (ADR-12): it sets ``deleted_at`` and keeps the row and its
  encrypted key. Every read ignores removed devices, except the checks about the
  master key, which must keep protecting them.
- The database file is pre-created with ``O_CREAT | O_EXCL`` and forced to mode
  600 with ``fchmod`` (umask-independent); SQLite journals inherit that mode.
- ``local_key`` is encrypted with Fernet under the master key in
  ``master.key`` (see ``master_key``). The key is created only by the first
  ``add`` or ``save_cloud_credentials`` into an empty database: a missing key file
  while devices or credentials exist is
  ``MasterKeyMissingError``, never a silent new key that would orphan them.
- ``Device`` never carries the key. Only ``local_key_for_driver`` returns it,
  and nothing here logs it or puts it in an error message.
- The constructor does no I/O. ``verify()`` decrypts one stored key so a wrong
  master key fails at startup instead of at the first command.
- Synchronous on purpose: every call opens a short-lived connection and runs in
  one transaction, so it is safe from any thread. Calls take well under a
  millisecond on local disk; async code may call them directly or through
  ``asyncio.to_thread``. ``known_devices`` fits the ``create_app`` provider.
- Adding an existing id is ``DuplicateDeviceError``. A stored device changes only
  through ``update_local_key`` (its key) and ``update_network`` (its IP and version);
  both overwrite the old values. Adding a removed id brings it back with the new data
  and key, keeping ``created_at``.
"""

import builtins
import contextlib
import logging
import os
import sqlite3
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken
from pydantic import SecretStr

from lume.devices.errors import (
    DeviceNotFoundError,
    DeviceStoreError,
    DuplicateDeviceError,
    InvalidDeviceError,
    MasterKeyInvalidError,
    MasterKeyMissingError,
)
from lume.devices.master_key import create_master_key, load_master_key
from lume.settings import Settings

logger = logging.getLogger(__name__)

DB_FILENAME = "lume.db"
MASTER_KEY_FILENAME = "master.key"
SCHEMA_VERSION = 3
DB_FILE_MODE = 0o600

_SCHEMA = """
CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    ip TEXT NULL,
    version TEXT NULL,
    local_key_enc BLOB NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT NULL
)
"""
_CREDENTIALS_SCHEMA = """
CREATE TABLE IF NOT EXISTS cloud_credentials (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    access_id_enc BLOB NOT NULL,
    secret_enc BLOB NOT NULL,
    region TEXT NOT NULL,
    updated_at TEXT NOT NULL
)
"""
_COLUMNS = "id, name, ip, version, created_at, updated_at"


# One ciphertext, of any kind: a row means that the master key is needed.
_ANY_SECRET = (
    "SELECT local_key_enc FROM devices UNION ALL SELECT secret_enc FROM cloud_credentials LIMIT 1"
)


def utc_now() -> datetime:
    return datetime.now(UTC)


@dataclass(frozen=True)
class Device:
    """A stored device, without its local_key."""

    id: str
    name: str
    ip: str | None
    version: str | None
    created_at: datetime
    updated_at: datetime


@dataclass(frozen=True)
class SavedCloudCredentials:
    """The remembered Tuya Cloud credentials; the repr masks both secrets."""

    access_id: SecretStr
    secret: SecretStr
    region: str


def _require(value: str, field: str) -> None:
    if not value.strip():
        raise InvalidDeviceError(f"{field} must not be empty")


def _device(row: tuple[str, str, str | None, str | None, str, str]) -> Device:
    device_id, name, ip, version, created_at, updated_at = row
    return Device(
        id=device_id,
        name=name,
        ip=ip,
        version=version,
        created_at=datetime.fromisoformat(created_at),
        updated_at=datetime.fromisoformat(updated_at),
    )


class DeviceRepository:
    def __init__(
        self, db_path: Path, key_path: Path, *, now: Callable[[], datetime] = utc_now
    ) -> None:
        self.db_path = db_path
        self.key_path = key_path
        self._now = now
        self._fernet: Fernet | None = None

    @classmethod
    def from_settings(cls, settings: Settings) -> "DeviceRepository":
        return cls(settings.data_dir / DB_FILENAME, settings.data_dir / MASTER_KEY_FILENAME)

    def __repr__(self) -> str:
        return f"DeviceRepository(db_path={self.db_path!r}, key_path={self.key_path!r})"

    def add(
        self,
        device_id: str,
        name: str,
        local_key: str,
        *,
        ip: str | None = None,
        version: str | None = None,
    ) -> Device:
        _require(device_id, "device id")
        _require(name, "name")
        _require(local_key, "local_key")
        stamp = self._now().astimezone(UTC).isoformat()
        with self._transaction() as conn:
            row = conn.execute(
                "SELECT deleted_at FROM devices WHERE id = ?", (device_id,)
            ).fetchone()
            if row is not None and row[0] is None:
                raise DuplicateDeviceError(device_id)
            token = self._cipher(conn, create=True).encrypt(local_key.encode())
            if row is not None:
                cursor = conn.execute(
                    "UPDATE devices SET name = ?, ip = ?, version = ?, local_key_enc = ?,"
                    " updated_at = ?, deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL",
                    (name, ip, version, token, stamp, device_id),
                )
                if cursor.rowcount == 0:  # brought back by someone else meanwhile
                    raise DuplicateDeviceError(device_id)
                return self._get(conn, device_id)
            try:
                conn.execute(
                    "INSERT INTO devices (id, name, ip, version, local_key_enc, created_at,"
                    " updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (device_id, name, ip, version, token, stamp, stamp),
                )
            except sqlite3.IntegrityError:
                raise DuplicateDeviceError(device_id) from None
            return self._get(conn, device_id)

    def get(self, device_id: str) -> Device:
        with self._transaction() as conn:
            return self._get(conn, device_id)

    def _get(self, conn: sqlite3.Connection, device_id: str) -> Device:
        row = conn.execute(
            f"SELECT {_COLUMNS} FROM devices WHERE id = ? AND deleted_at IS NULL", (device_id,)
        ).fetchone()
        if row is None:
            raise DeviceNotFoundError(device_id)
        return _device(row)

    def list(self) -> builtins.list[Device]:
        """All devices, oldest first."""
        with self._transaction() as conn:
            rows = conn.execute(
                f"SELECT {_COLUMNS} FROM devices WHERE deleted_at IS NULL ORDER BY created_at, id"
            )
            return [_device(row) for row in rows]

    def remove(self, device_id: str) -> None:
        """Hide a device, keeping its row and encrypted key; ``add`` brings it back."""
        stamp = self._now().astimezone(UTC).isoformat()
        with self._transaction() as conn:
            cursor = conn.execute(
                "UPDATE devices SET updated_at = ?, deleted_at = ?"
                " WHERE id = ? AND deleted_at IS NULL",
                (stamp, stamp, device_id),
            )
            if cursor.rowcount == 0:
                raise DeviceNotFoundError(device_id)

    def update_local_key(self, device_id: str, local_key: str) -> bool:
        """Replace the stored key; False, writing nothing, when it is the same one.

        The old key is overwritten. Raises ``DeviceNotFoundError`` for an unknown or
        removed id, and ``MasterKeyError`` when the stored key cannot be read.
        """
        _require(local_key, "local_key")
        stamp = self._now().astimezone(UTC).isoformat()
        with self._transaction() as conn:
            if self._local_key(conn, device_id) == local_key:
                return False
            token = self._cipher(conn, create=False).encrypt(local_key.encode())
            cursor = conn.execute(
                "UPDATE devices SET local_key_enc = ?, updated_at = ?"
                " WHERE id = ? AND deleted_at IS NULL",
                (token, stamp, device_id),
            )
            if cursor.rowcount == 0:  # removed by someone else meanwhile
                raise DeviceNotFoundError(device_id)
        return True

    def update_network(self, device_id: str, *, ip: str, version: str | None) -> bool:
        """Store the address found on the LAN; False, writing nothing, when unchanged.

        ``version=None`` (not known) keeps the stored one. Raises
        ``DeviceNotFoundError`` for an unknown or removed id.
        """
        stamp = self._now().astimezone(UTC).isoformat()
        with self._transaction() as conn:
            device = self._get(conn, device_id)
            version = version or device.version
            if (device.ip, device.version) == (ip, version):
                return False
            cursor = conn.execute(
                "UPDATE devices SET ip = ?, version = ?, updated_at = ?"
                " WHERE id = ? AND deleted_at IS NULL",
                (ip, version, stamp, device_id),
            )
            if cursor.rowcount == 0:  # removed by someone else meanwhile
                raise DeviceNotFoundError(device_id)
        return True

    def known_devices(self) -> builtins.list[str]:
        """Device ids, oldest first. Usable as the ``create_app`` provider."""
        return [device.id for device in self.list()]

    def local_key_for_driver(self, device_id: str) -> str:
        """The decrypted local_key. For the driver only: never log or return it."""
        with self._transaction() as conn:
            return self._local_key(conn, device_id)

    def _local_key(self, conn: sqlite3.Connection, device_id: str) -> str:
        row = conn.execute(
            "SELECT local_key_enc FROM devices WHERE id = ? AND deleted_at IS NULL",
            (device_id,),
        ).fetchone()
        if row is None:
            raise DeviceNotFoundError(device_id)
        return self._decrypt(conn, row[0])

    def save_cloud_credentials(self, credentials: SavedCloudCredentials) -> None:
        """Remember the Tuya Cloud credentials, replacing the ones saved before."""
        stamp = self._now().astimezone(UTC).isoformat()
        with self._transaction() as conn:
            conn.execute("PRAGMA secure_delete = ON")
            cipher = self._cipher(conn, create=True)
            conn.execute(
                "INSERT INTO cloud_credentials (id, access_id_enc, secret_enc, region, updated_at)"
                " VALUES (1, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET"
                " access_id_enc = excluded.access_id_enc, secret_enc = excluded.secret_enc,"
                " region = excluded.region, updated_at = excluded.updated_at",
                (
                    cipher.encrypt(credentials.access_id.get_secret_value().encode()),
                    cipher.encrypt(credentials.secret.get_secret_value().encode()),
                    credentials.region,
                    stamp,
                ),
            )

    def cloud_credentials(self) -> SavedCloudCredentials | None:
        """The remembered credentials. For the cloud import only: never log or return them."""
        with self._transaction() as conn:
            row = conn.execute(
                "SELECT access_id_enc, secret_enc, region FROM cloud_credentials"
            ).fetchone()
            if row is None:
                return None
            return SavedCloudCredentials(
                access_id=SecretStr(self._decrypt(conn, row[0])),
                secret=SecretStr(self._decrypt(conn, row[1])),
                region=row[2],
            )

    def cloud_credentials_region(self) -> str | None:
        """The region of the remembered credentials, or None without any. Decrypts nothing."""
        with self._transaction() as conn:
            row = conn.execute("SELECT region FROM cloud_credentials").fetchone()
            return None if row is None else str(row[0])

    def forget_cloud_credentials(self) -> None:
        """Erase the remembered credentials; nothing to do without any."""
        with self._transaction() as conn:
            conn.execute("PRAGMA secure_delete = ON")
            conn.execute("DELETE FROM cloud_credentials")

    def verify(self) -> None:
        """Check that the master key decrypts a stored key, of a removed device too.

        Without devices, it checks the remembered cloud credentials instead. No-op when
        the database has neither.
        """
        with self._transaction() as conn:
            row = conn.execute(_ANY_SECRET).fetchone()
            if row is not None:
                self._decrypt(conn, row[0])

    def _decrypt(self, conn: sqlite3.Connection, token: bytes) -> str:
        cipher = self._cipher(conn, create=False)
        try:
            return cipher.decrypt(token).decode()
        except InvalidToken:
            raise MasterKeyInvalidError(
                f"master key {self.key_path} does not decrypt the stored keys"
            ) from None

    def _cipher(self, conn: sqlite3.Connection, *, create: bool) -> Fernet:
        if self._fernet is not None:
            return self._fernet
        if not self.key_path.exists():
            has_secrets = conn.execute(_ANY_SECRET).fetchone() is not None
            if has_secrets or not create:
                raise MasterKeyMissingError(
                    f"master key file {self.key_path} is missing but {self.db_path} "
                    "holds data encrypted with it"
                )
            create_master_key(self.key_path)
        try:
            self._fernet = load_master_key(self.key_path)
        except FileNotFoundError:
            raise MasterKeyMissingError(f"master key file {self.key_path} is missing") from None
        return self._fernet

    @contextlib.contextmanager
    def _transaction(self) -> Iterator[sqlite3.Connection]:
        self._create_db_file()
        with contextlib.closing(sqlite3.connect(self.db_path)) as conn, conn:
            self._ensure_schema(conn)
            yield conn

    def _create_db_file(self) -> None:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        try:
            fd = os.open(self.db_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, DB_FILE_MODE)
        except FileExistsError:
            return
        try:
            os.fchmod(fd, DB_FILE_MODE)
        finally:
            os.close(fd)

    def _ensure_schema(self, conn: sqlite3.Connection) -> None:
        if self._schema_version(conn) == SCHEMA_VERSION:
            return
        # Look again under the write lock: another thread or process may have migrated.
        conn.execute("BEGIN IMMEDIATE")
        old_version = self._schema_version(conn)
        migrated = old_version < SCHEMA_VERSION
        if migrated:
            conn.execute(_SCHEMA)
            # The table may be there already: version 1, or 0 when the first release
            # was stopped between creating the table and marking the version.
            columns = {row[1] for row in conn.execute("PRAGMA table_info(devices)")}
            if "deleted_at" not in columns:
                conn.execute("ALTER TABLE devices ADD COLUMN deleted_at TEXT NULL")
            conn.execute(_CREDENTIALS_SCHEMA)
            conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
        conn.commit()
        if migrated:
            if old_version > 0:
                logger.info(
                    "migrated device database %s from schema v%d to v%d",
                    self.db_path,
                    old_version,
                    SCHEMA_VERSION,
                )
            else:
                logger.debug(
                    "initialized device database %s (schema v%d)",
                    self.db_path,
                    SCHEMA_VERSION,
                )

    def _schema_version(self, conn: sqlite3.Connection) -> int:
        version: int = conn.execute("PRAGMA user_version").fetchone()[0]
        if version > SCHEMA_VERSION:
            raise DeviceStoreError(
                f"{self.db_path} has schema version {version}; "
                f"this build supports up to {SCHEMA_VERSION}"
            )
        return version
