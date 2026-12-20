import logging
import os
import sqlite3
import stat
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from cryptography.fernet import Fernet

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
        assert conn.execute("PRAGMA user_version").fetchone()[0] == 1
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
    }


def test_newer_schema_version_is_rejected(repo: DeviceRepository, data_dir: Path) -> None:
    repo.list()
    with sqlite3.connect(data_dir / "smarthouse.db") as conn:
        conn.execute("PRAGMA user_version = 2")
    with pytest.raises(DeviceStoreError, match="schema version 2"):
        make_repo(data_dir).list()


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
