import logging
import os
import sqlite3
import stat
import threading
from collections.abc import Callable, Iterator
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from cryptography.fernet import Fernet
from pydantic import SecretStr

from smarthouse.devices import (
    Device,
    DeviceNotFoundError,
    DeviceRepository,
    DeviceStoreError,
    DuplicateDeviceError,
    InvalidDeviceError,
    MasterKeyError,
    MasterKeyInvalidError,
    MasterKeyMissingError,
    MasterKeyPermissionError,
    SavedCloudCredentials,
)
from smarthouse.settings import Settings

# Fake keys only: never a real Tuya local_key.
KEY_1 = "fake-local-key-01"
KEY_2 = "fake-local-key-02"
T0 = datetime(2026, 12, 19, 12, 0, tzinfo=UTC)


class Clock:
    def __init__(self) -> None:
        self.current = T0

    def __call__(self) -> datetime:
        value = self.current
        self.current += timedelta(seconds=1)
        return value


def make_repo(data_dir: Path, now: Callable[[], datetime] | None = None) -> DeviceRepository:
    if now is None:
        return DeviceRepository(data_dir / "smarthouse.db", data_dir / "master.key")
    return DeviceRepository(data_dir / "smarthouse.db", data_dir / "master.key", now=now)


@pytest.fixture
def data_dir(tmp_path: Path) -> Path:
    return tmp_path / "data"


@pytest.fixture
def repo(data_dir: Path) -> DeviceRepository:
    return make_repo(data_dir, Clock())


@pytest.fixture
def permissive_umask() -> Iterator[None]:
    old = os.umask(0)
    try:
        yield
    finally:
        os.umask(old)


def mode(path: Path) -> int:
    return stat.S_IMODE(path.stat().st_mode)


def master_key_text(data_dir: Path) -> str:
    return (data_dir / "master.key").read_text().strip()


def raw_key_column(data_dir: Path, device_id: str) -> bytes:
    with sqlite3.connect(data_dir / "smarthouse.db") as conn:
        query = "SELECT local_key_enc FROM devices WHERE id = ?"
        row = conn.execute(query, (device_id,)).fetchone()
    assert row is not None
    value = row[0]
    assert isinstance(value, bytes)
    return value


def replace_master_key(data_dir: Path, new_key: bytes) -> None:
    path = data_dir / "master.key"
    path.write_bytes(new_key)
    path.chmod(0o600)


# --- round trip -------------------------------------------------------------


def test_constructor_does_no_io(data_dir: Path) -> None:
    make_repo(data_dir)
    assert not data_dir.exists()


def test_add_get_list_remove_round_trip(repo: DeviceRepository) -> None:
    added = repo.add("d1", "Teto", KEY_1, ip="192.168.0.10", version="3.3")
    repo.add("d2", "Abajur", KEY_2)

    assert added == Device(
        id="d1", name="Teto", ip="192.168.0.10", version="3.3", created_at=T0, updated_at=T0
    )
    assert repo.get("d1") == added
    second = repo.get("d2")
    assert (second.ip, second.version) == (None, None)
    assert [d.id for d in repo.list()] == ["d1", "d2"]

    repo.remove("d1")
    assert [d.id for d in repo.list()] == ["d2"]
    with pytest.raises(DeviceNotFoundError):
        repo.get("d1")


def test_empty_repository_lists_nothing(repo: DeviceRepository) -> None:
    assert repo.list() == []
    assert repo.known_devices() == []


def test_known_devices_lists_ids(repo: DeviceRepository) -> None:
    repo.add("d1", "Teto", KEY_1)
    repo.add("d2", "Abajur", KEY_2)
    assert repo.known_devices() == ["d1", "d2"]


def test_local_key_for_driver_returns_plaintext(repo: DeviceRepository, data_dir: Path) -> None:
    repo.add("d1", "Teto", KEY_1)
    repo.add("d2", "Abajur", KEY_2)
    assert repo.local_key_for_driver("d1") == KEY_1
    # A fresh instance (e.g. after a restart) reads the persisted key file.
    assert make_repo(data_dir).local_key_for_driver("d2") == KEY_2


def test_timestamps_are_iso_utc(repo: DeviceRepository, data_dir: Path) -> None:
    repo.add("d1", "Teto", KEY_1)
    with sqlite3.connect(data_dir / "smarthouse.db") as conn:
        created, updated = conn.execute(
            "SELECT created_at, updated_at FROM devices WHERE id = 'd1'"
        ).fetchone()
    assert created == updated == "2026-12-19T12:00:00+00:00"
    assert repo.get("d1").created_at.tzinfo is not None


def test_from_settings_uses_data_dir(data_dir: Path) -> None:
    repo = DeviceRepository.from_settings(Settings(data_dir=data_dir))
    repo.add("d1", "Teto", KEY_1)
    assert (data_dir / "smarthouse.db").is_file()
    assert (data_dir / "master.key").is_file()


def test_schema_and_user_version(repo: DeviceRepository, data_dir: Path) -> None:
    repo.list()
    with sqlite3.connect(data_dir / "smarthouse.db") as conn:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == 3
        columns = {
            row[1]: (row[2], bool(row[3]), bool(row[5]))
            for row in conn.execute("PRAGMA table_info(devices)")
        }
    assert columns == {
        "id": ("TEXT", False, True),
        "name": ("TEXT", True, False),
        "ip": ("TEXT", False, False),
        "version": ("TEXT", False, False),
        "local_key_enc": ("BLOB", True, False),
        "created_at": ("TEXT", True, False),
        "updated_at": ("TEXT", True, False),
        "deleted_at": ("TEXT", False, False),
    }


def test_newer_schema_version_is_rejected(repo: DeviceRepository, data_dir: Path) -> None:
    repo.list()
    with sqlite3.connect(data_dir / "smarthouse.db") as conn:
        conn.execute("PRAGMA user_version = 4")
    with pytest.raises(DeviceStoreError, match="schema version 4"):
        make_repo(data_dir).list()


# --- migration from schema version 1 ------------------------------------------

V1_SCHEMA = """
CREATE TABLE devices (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    ip TEXT NULL,
    version TEXT NULL,
    local_key_enc BLOB NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
)
"""


def make_v1(data_dir: Path, *, version: int = 1) -> None:
    """A database as written by the first release, with one device."""
    data_dir.mkdir()
    key = Fernet.generate_key()
    replace_master_key(data_dir, key)
    stamp = T0.isoformat()
    with sqlite3.connect(data_dir / "smarthouse.db") as conn:
        conn.execute(V1_SCHEMA)
        conn.execute(
            "INSERT INTO devices VALUES (?, ?, ?, ?, ?, ?, ?)",
            (
                "d1",
                "Teto",
                "192.168.0.10",
                "3.3",
                Fernet(key).encrypt(KEY_1.encode()),
                stamp,
                stamp,
            ),
        )
        conn.execute(f"PRAGMA user_version = {version}")
    (data_dir / "smarthouse.db").chmod(0o600)


# Version 0 with a table: the first release was killed between the two statements.
@pytest.mark.parametrize("version", [0, 1])
def test_version_1_database_is_migrated_with_its_devices(data_dir: Path, version: int) -> None:
    make_v1(data_dir, version=version)
    before = raw_key_column(data_dir, "d1")
    repo = make_repo(data_dir)
    repo.verify()
    assert repo.get("d1") == Device("d1", "Teto", "192.168.0.10", "3.3", T0, T0)
    assert repo.local_key_for_driver("d1") == KEY_1
    assert raw_key_column(data_dir, "d1") == before
    with sqlite3.connect(data_dir / "smarthouse.db") as conn:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == 3
    assert mode(data_dir / "smarthouse.db") == 0o600
    repo.remove("d1")
    assert make_repo(data_dir).list() == []


def test_concurrent_first_access_migrates_once(data_dir: Path) -> None:
    make_v1(data_dir)
    barrier = threading.Barrier(8)
    results: list[object] = []

    def open_it() -> None:
        repo = make_repo(data_dir)
        barrier.wait()
        try:
            results.append(repo.known_devices())
        except Exception as exc:
            results.append(exc)

    threads = [threading.Thread(target=open_it) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert results == [["d1"]] * 8


# --- logical removal ----------------------------------------------------------


def test_removed_device_is_hidden_but_its_row_and_key_stay(
    repo: DeviceRepository, data_dir: Path
) -> None:
    repo.add("d1", "Teto", KEY_1)
    repo.add("d2", "Abajur", KEY_2)
    encrypted = raw_key_column(data_dir, "d1")
    repo.remove("d1")

    assert repo.known_devices() == ["d2"]
    for action in (repo.get, repo.local_key_for_driver, repo.remove):
        with pytest.raises(DeviceNotFoundError, match="d1"):
            action("d1")
    assert raw_key_column(data_dir, "d1") == encrypted
    with sqlite3.connect(data_dir / "smarthouse.db") as conn:
        rows = conn.execute("SELECT id, updated_at, deleted_at FROM devices ORDER BY id").fetchall()
    removed_at = (T0 + timedelta(seconds=2)).isoformat()
    assert rows[0] == ("d1", removed_at, removed_at)
    assert rows[1][2] is None


def test_adding_a_removed_id_brings_it_back_with_the_new_data(repo: DeviceRepository) -> None:
    repo.add("d1", "Teto", KEY_1, ip="192.168.0.10", version="3.3")
    repo.remove("d1")
    back = repo.add("d1", "Teto novo", KEY_2)
    assert back == Device("d1", "Teto novo", None, None, T0, T0 + timedelta(seconds=2))
    assert repo.list() == [back]
    assert repo.local_key_for_driver("d1") == KEY_2
    with pytest.raises(DuplicateDeviceError):
        repo.add("d1", "Teto", KEY_1)


def test_removed_devices_still_need_their_master_key(
    repo: DeviceRepository, data_dir: Path
) -> None:
    """A new key would make the removed ones unreadable, so none is created silently."""
    repo.add("d1", "Teto", KEY_1)
    repo.remove("d1")
    (data_dir / "master.key").unlink()
    with pytest.raises(MasterKeyMissingError):
        make_repo(data_dir).add("d2", "Abajur", KEY_2)
    assert not (data_dir / "master.key").exists()


# --- ciphertext on disk -----------------------------------------------------


def test_column_and_raw_db_bytes_do_not_contain_plaintext(
    repo: DeviceRepository, data_dir: Path
) -> None:
    repo.add("d1", "Teto", KEY_1)

    column = raw_key_column(data_dir, "d1")
    assert column != KEY_1.encode()
    assert KEY_1.encode() not in column
    assert Fernet(master_key_text(data_dir).encode()).decrypt(column) == KEY_1.encode()

    for path in data_dir.iterdir():
        if path.name != "master.key":
            assert KEY_1.encode() not in path.read_bytes(), path.name


# --- permissions ------------------------------------------------------------


@pytest.mark.usefixtures("permissive_umask")
def test_db_and_master_key_are_mode_600_even_with_permissive_umask(
    repo: DeviceRepository, data_dir: Path
) -> None:
    repo.add("d1", "Teto", KEY_1)
    assert mode(data_dir / "smarthouse.db") == 0o600
    assert mode(data_dir / "master.key") == 0o600


def test_master_key_is_a_valid_fernet_key_and_reused(
    repo: DeviceRepository, data_dir: Path
) -> None:
    repo.add("d1", "Teto", KEY_1)
    first = master_key_text(data_dir)
    Fernet(first.encode())
    make_repo(data_dir).add("d2", "Abajur", KEY_2)
    assert master_key_text(data_dir) == first


def test_existing_data_dir_mode_is_untouched(data_dir: Path) -> None:
    data_dir.mkdir(mode=0o755)
    data_dir.chmod(0o755)
    make_repo(data_dir).add("d1", "Teto", KEY_1)
    assert mode(data_dir) == 0o755


@pytest.mark.parametrize("bad_mode", [0o640, 0o604, 0o644, 0o660])
def test_too_open_master_key_fails(data_dir: Path, bad_mode: int) -> None:
    make_repo(data_dir).add("d1", "Teto", KEY_1)
    (data_dir / "master.key").chmod(bad_mode)
    fresh = make_repo(data_dir)
    with pytest.raises(MasterKeyPermissionError):
        fresh.local_key_for_driver("d1")
    with pytest.raises(MasterKeyPermissionError):
        fresh.add("d2", "Abajur", KEY_2)
    with pytest.raises(MasterKeyPermissionError):
        fresh.verify()


# --- wrong / missing key ----------------------------------------------------


def test_wrong_master_key_fails_loudly(data_dir: Path) -> None:
    make_repo(data_dir).add("d1", "Teto", KEY_1)
    replace_master_key(data_dir, Fernet.generate_key())
    fresh = make_repo(data_dir)
    with pytest.raises(MasterKeyInvalidError):
        fresh.local_key_for_driver("d1")
    with pytest.raises(MasterKeyInvalidError):
        fresh.verify()


def test_malformed_master_key_fails(data_dir: Path) -> None:
    make_repo(data_dir).add("d1", "Teto", KEY_1)
    replace_master_key(data_dir, b"not-a-fernet-key")
    with pytest.raises(MasterKeyInvalidError):
        make_repo(data_dir).local_key_for_driver("d1")


def test_missing_key_with_existing_devices_fails(data_dir: Path) -> None:
    make_repo(data_dir).add("d1", "Teto", KEY_1)
    (data_dir / "master.key").unlink()
    fresh = make_repo(data_dir)
    with pytest.raises(MasterKeyMissingError):
        fresh.local_key_for_driver("d1")
    with pytest.raises(MasterKeyMissingError):
        fresh.add("d2", "Abajur", KEY_2)
    with pytest.raises(MasterKeyMissingError):
        fresh.verify()
    assert not (data_dir / "master.key").exists()
    # Metadata stays readable without the key.
    assert fresh.known_devices() == ["d1"]


def test_master_key_errors_share_a_base() -> None:
    for cls in (MasterKeyPermissionError, MasterKeyMissingError, MasterKeyInvalidError):
        assert issubclass(cls, MasterKeyError)
        assert issubclass(cls, DeviceStoreError)


def test_verify_is_noop_on_empty_repository(repo: DeviceRepository, data_dir: Path) -> None:
    repo.verify()
    assert not (data_dir / "master.key").exists()


def test_verify_passes_with_the_right_key(repo: DeviceRepository, data_dir: Path) -> None:
    repo.add("d1", "Teto", KEY_1)
    make_repo(data_dir).verify()


# --- unknown id, duplicates, validation --------------------------------------


def test_unknown_id_get_remove_decrypt_raise(repo: DeviceRepository) -> None:
    repo.add("d1", "Teto", KEY_1)
    with pytest.raises(DeviceNotFoundError, match="ghost"):
        repo.get("ghost")
    with pytest.raises(DeviceNotFoundError, match="ghost"):
        repo.remove("ghost")
    with pytest.raises(DeviceNotFoundError, match="ghost"):
        repo.local_key_for_driver("ghost")
    assert repo.known_devices() == ["d1"]


def test_unknown_id_on_empty_repository_creates_no_key(
    repo: DeviceRepository, data_dir: Path
) -> None:
    with pytest.raises(DeviceNotFoundError):
        repo.local_key_for_driver("ghost")
    assert not (data_dir / "master.key").exists()


def test_duplicate_add_raises_and_keeps_original(repo: DeviceRepository) -> None:
    original = repo.add("d1", "Teto", KEY_1)
    with pytest.raises(DuplicateDeviceError, match="d1"):
        repo.add("d1", "Outro", KEY_2)
    assert repo.get("d1") == original
    assert repo.local_key_for_driver("d1") == KEY_1


@pytest.mark.parametrize(
    ("device_id", "name", "local_key"),
    [("", "Teto", KEY_1), ("d1", "", KEY_1), ("d1", "Teto", ""), ("  ", "Teto", KEY_1)],
)
def test_empty_fields_are_rejected(
    repo: DeviceRepository, data_dir: Path, device_id: str, name: str, local_key: str
) -> None:
    with pytest.raises(InvalidDeviceError):
        repo.add(device_id, name, local_key)
    assert repo.known_devices() == []
    assert issubclass(InvalidDeviceError, ValueError)


# --- replacing a key ----------------------------------------------------------


def test_update_local_key_replaces_only_the_key(repo: DeviceRepository, data_dir: Path) -> None:
    added = repo.add("d1", "Teto", KEY_1, ip="192.168.0.10", version="3.3")
    repo.add("d2", "Abajur", KEY_1)
    assert repo.update_local_key("d1", KEY_2) is True
    assert repo.local_key_for_driver("d1") == KEY_2
    assert repo.local_key_for_driver("d2") == KEY_1
    assert repo.get("d1") == replace(added, updated_at=T0 + timedelta(seconds=2))
    assert KEY_2.encode() not in raw_key_column(data_dir, "d1")


def test_update_local_key_with_the_same_key_writes_nothing(
    repo: DeviceRepository, data_dir: Path
) -> None:
    added = repo.add("d1", "Teto", KEY_1)
    encrypted = raw_key_column(data_dir, "d1")
    assert repo.update_local_key("d1", KEY_1) is False
    assert repo.get("d1") == added
    assert raw_key_column(data_dir, "d1") == encrypted


def test_update_local_key_rejects_unknown_removed_and_blank(
    repo: DeviceRepository, data_dir: Path
) -> None:
    repo.add("d1", "Teto", KEY_1)
    with pytest.raises(InvalidDeviceError):
        repo.update_local_key("d1", " ")
    with pytest.raises(DeviceNotFoundError):
        repo.update_local_key("ghost", KEY_2)
    encrypted = raw_key_column(data_dir, "d1")
    repo.remove("d1")
    with pytest.raises(DeviceNotFoundError):
        repo.update_local_key("d1", KEY_2)
    assert raw_key_column(data_dir, "d1") == encrypted


# --- the discovered address ----------------------------------------------------


def test_update_network_changes_only_ip_and_version(repo: DeviceRepository) -> None:
    added = repo.add("d1", "Teto", KEY_1)
    other = repo.add("d2", "Abajur", KEY_2, ip="192.168.0.11", version="3.3")
    assert repo.update_network("d1", ip="192.168.0.10", version="3.4") is True
    assert repo.get("d1") == replace(
        added, ip="192.168.0.10", version="3.4", updated_at=T0 + timedelta(seconds=2)
    )
    assert repo.local_key_for_driver("d1") == KEY_1
    assert repo.get("d2") == other


def test_update_network_without_a_version_keeps_the_stored_one(repo: DeviceRepository) -> None:
    repo.add("d1", "Teto", KEY_1, ip="192.168.0.10", version="3.3")
    assert repo.update_network("d1", ip="192.168.0.20", version=None) is True
    assert (repo.get("d1").ip, repo.get("d1").version) == ("192.168.0.20", "3.3")


@pytest.mark.parametrize("version", ["3.3", None])
def test_update_network_with_the_same_values_writes_nothing(
    repo: DeviceRepository, version: str | None
) -> None:
    added = repo.add("d1", "Teto", KEY_1, ip="192.168.0.10", version="3.3")
    assert repo.update_network("d1", ip="192.168.0.10", version=version) is False
    assert repo.get("d1") == added


def test_update_network_does_not_need_the_master_key(
    repo: DeviceRepository, data_dir: Path
) -> None:
    repo.add("d1", "Teto", KEY_1)
    (data_dir / "master.key").unlink()
    assert make_repo(data_dir).update_network("d1", ip="192.168.0.10", version=None) is True


def test_update_network_rejects_unknown_and_removed(repo: DeviceRepository) -> None:
    repo.add("d1", "Teto", KEY_1)
    repo.remove("d1")
    for device_id in ("d1", "ghost"):
        with pytest.raises(DeviceNotFoundError):
            repo.update_network(device_id, ip="192.168.0.10", version="3.4")


# --- secrets never leak -----------------------------------------------------


def collect_errors(data_dir: Path) -> list[BaseException]:
    """Trigger every error path once and return the raised exceptions."""
    errors: list[BaseException] = []

    def capture(action: Callable[[], object]) -> None:
        try:
            action()
        except DeviceStoreError as exc:
            errors.append(exc)
        else:
            raise AssertionError("expected a DeviceStoreError")

    repo = make_repo(data_dir)
    repo.add("d1", "Teto", KEY_1)
    capture(lambda: repo.add("d1", "Teto", KEY_2))
    capture(lambda: repo.add("d9", "Teto", ""))
    capture(lambda: repo.get("ghost"))
    capture(lambda: repo.local_key_for_driver("ghost"))

    key_path = data_dir / "master.key"
    original = key_path.read_bytes()
    key_path.chmod(0o644)
    capture(lambda: make_repo(data_dir).local_key_for_driver("d1"))
    key_path.chmod(0o600)

    replace_master_key(data_dir, Fernet.generate_key())
    capture(lambda: make_repo(data_dir).local_key_for_driver("d1"))
    capture(lambda: make_repo(data_dir).verify())
    replace_master_key(data_dir, original)

    key_path.unlink()
    capture(lambda: make_repo(data_dir).local_key_for_driver("d1"))
    key_path.write_bytes(original)
    key_path.chmod(0o600)
    return errors


def secrets_of(data_dir: Path) -> list[str]:
    return [KEY_1, KEY_2, master_key_text(data_dir)]


def test_reprs_and_errors_never_contain_secrets(data_dir: Path) -> None:
    errors = collect_errors(data_dir)
    repo = make_repo(data_dir)
    texts = [repr(repo), str(repo), repr(repo.get("d1")), str(repo.get("d1")), repr(repo.list())]
    for exc in errors:
        texts += [str(exc), repr(exc), repr(exc.__cause__), repr(exc.__context__)]
    for secret in secrets_of(data_dir):
        for text in texts:
            assert secret not in text


def test_nothing_secret_is_logged(data_dir: Path, caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.DEBUG):
        collect_errors(data_dir)
        repo = make_repo(data_dir)
        repo.get("d1")
        repo.local_key_for_driver("d1")
        repo.verify()
    logged = caplog.text + "".join(repr(r.args) for r in caplog.records)
    for secret in secrets_of(data_dir):
        assert secret not in logged


# --- remembered cloud credentials (ADR-17) -----------------------------------

ACCESS_ID = "fake-access-id-7f3a"
SECRET = "fake-cloud-secret-9c1d"


def credentials(
    access_id: str = ACCESS_ID, secret: str = SECRET, region: str = "us"
) -> SavedCloudCredentials:
    return SavedCloudCredentials(SecretStr(access_id), SecretStr(secret), region)


def credential_tokens(data_dir: Path) -> tuple[bytes, bytes]:
    with sqlite3.connect(data_dir / "smarthouse.db") as conn:
        row = conn.execute("SELECT access_id_enc, secret_enc FROM cloud_credentials").fetchone()
    return row[0], row[1]


def test_cloud_credentials_round_trip_encrypted(repo: DeviceRepository, data_dir: Path) -> None:
    assert repo.cloud_credentials() is None
    assert repo.cloud_credentials_region() is None
    repo.save_cloud_credentials(credentials())

    fresh = make_repo(data_dir)
    assert fresh.cloud_credentials() == credentials()
    assert fresh.cloud_credentials_region() == "us"
    raw = (data_dir / "smarthouse.db").read_bytes()
    for secret in (ACCESS_ID, SECRET):
        assert secret.encode() not in raw
        assert secret not in repr(fresh.cloud_credentials())
    assert mode(data_dir / "master.key") == 0o600


def test_replacing_and_forgetting_erase_the_old_ciphertext(
    repo: DeviceRepository, data_dir: Path
) -> None:
    repo.save_cloud_credentials(credentials())
    first = credential_tokens(data_dir)
    # Shorter values, so the new row does not simply cover the old one.
    repo.save_cloud_credentials(credentials("other", "other", "eu"))
    assert repo.cloud_credentials() == credentials("other", "other", "eu")
    second = credential_tokens(data_dir)
    repo.forget_cloud_credentials()
    assert repo.cloud_credentials() is None
    repo.forget_cloud_credentials()  # nothing left: no error
    raw = (data_dir / "smarthouse.db").read_bytes()
    # A piece from the middle of each token: a leftover would show it.
    for token in (*first, *second):
        assert token[20:80] not in raw


def test_saved_credentials_alone_need_their_master_key(data_dir: Path) -> None:
    make_repo(data_dir).save_cloud_credentials(credentials())
    replace_master_key(data_dir, Fernet.generate_key())
    with pytest.raises(MasterKeyInvalidError):
        make_repo(data_dir).verify()
    (data_dir / "master.key").unlink()
    fresh = make_repo(data_dir)
    for action in (fresh.verify, fresh.cloud_credentials):
        with pytest.raises(MasterKeyMissingError):
            action()
    with pytest.raises(MasterKeyMissingError):
        fresh.add("d1", "Teto", KEY_1)
    assert not (data_dir / "master.key").exists()
    # Forgetting works without the key, and is the way out.
    fresh.forget_cloud_credentials()
    fresh.add("d1", "Teto", KEY_1)
    assert fresh.local_key_for_driver("d1") == KEY_1


def test_version_2_database_gains_the_credentials_table(
    repo: DeviceRepository, data_dir: Path
) -> None:
    repo.add("d1", "Teto", KEY_1)
    with sqlite3.connect(data_dir / "smarthouse.db") as conn:
        conn.execute("DROP TABLE cloud_credentials")
        conn.execute("PRAGMA user_version = 2")
    migrated = make_repo(data_dir)
    assert migrated.cloud_credentials() is None
    migrated.save_cloud_credentials(credentials())
    assert migrated.cloud_credentials() == credentials()
    assert migrated.local_key_for_driver("d1") == KEY_1
