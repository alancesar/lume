"""An unusable master key while the app runs is a 503, never a 500 or a 201 (ADR-04).

A 201 would be the worst answer: the repository caches the key it read, so a new
device could be encrypted with a key that is no longer on disk and be lost at the
next restart.
"""

import logging
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from smarthouse.config import ConfigStore
from smarthouse.devices import DeviceRepository
from smarthouse.drivers.fake import FakeDriver
from smarthouse.main import create_app
from smarthouse.onboarding import CloudCredentials, CloudDevice

STORED_KEY = "sentinel-key-stored-1111"
NEW_KEY = "sentinel-key-new-2222"
CREDS = {
    "access_id": "sentinel-access-id-7f3a",
    "secret": "sentinel-cloud-secret-9c1d",
    "region": "eu",
}
DEVICE = {"id": "dev-new", "name": "New", "local_key": NEW_KEY}
REPLACEMENT = Fernet.generate_key()

ROUTES = [("/api/devices", DEVICE), ("/api/onboarding/import", CREDS)]


def remove(key_path: Path) -> None:
    key_path.unlink()


def open_up(key_path: Path) -> None:
    key_path.chmod(0o644)


def replace(key_path: Path) -> None:
    key_path.write_bytes(REPLACEMENT + b"\n")


def garble(key_path: Path) -> None:
    key_path.write_bytes(b"not a key\n")


class CountingCloud:
    def __init__(self) -> None:
        self.calls = 0
        self.during_fetch: Callable[[], None] = lambda: None

    def fetch_devices(self, credentials: CloudCredentials) -> list[CloudDevice]:
        self.calls += 1
        self.during_fetch()
        return [CloudDevice(id="dev-new", name="New", local_key=NEW_KEY, category="dj", sub=False)]


@pytest.fixture
def cloud() -> CountingCloud:
    return CountingCloud()


@pytest.fixture
def repo(tmp_path: Path) -> DeviceRepository:
    """Like the CLI: one stored device, and `verify()` has cached the key."""
    repo = DeviceRepository(tmp_path / "data" / "smarthouse.db", tmp_path / "data" / "master.key")
    repo.add("dev-old", "Old", STORED_KEY)
    repo.verify()
    return repo


@pytest.fixture
def client(repo: DeviceRepository, cloud: CountingCloud, tmp_path: Path) -> Iterator[TestClient]:
    app = create_app(
        FakeDriver(),
        ConfigStore(tmp_path / "config.yaml"),
        known_devices=repo.known_devices,
        device_repository=repo,
        cloud_client=cloud,
    )
    with TestClient(app) as c:
        yield c


@pytest.mark.parametrize("damage", [remove, open_up, replace, garble])
@pytest.mark.parametrize(("path", "body"), ROUTES)
def test_unusable_master_key_is_a_generic_503(
    client: TestClient,
    repo: DeviceRepository,
    cloud: CountingCloud,
    caplog: pytest.LogCaptureFixture,
    damage: Callable[[Path], None],
    path: str,
    body: dict[str, str],
) -> None:
    caplog.set_level(logging.DEBUG)
    original = repo.key_path.read_text().strip()
    damage(repo.key_path)

    response = client.post(path, json=body)

    assert response.status_code == 503
    assert response.json() == {"detail": "device store unavailable"}
    assert repo.known_devices() == ["dev-old"]
    assert cloud.calls == 0  # refused before the credentials leave the machine
    assert "MasterKey" in caplog.text and str(repo.key_path) in caplog.text
    secrets = [original, REPLACEMENT.decode(), STORED_KEY, NEW_KEY]
    for secret in [*secrets, CREDS["access_id"], CREDS["secret"]]:
        assert secret not in response.text and secret not in caplog.text


def test_key_lost_during_the_cloud_call_stores_nothing(
    client: TestClient, repo: DeviceRepository, cloud: CountingCloud
) -> None:
    cloud.during_fetch = repo.key_path.unlink
    response = client.post("/api/onboarding/import", json=CREDS)
    assert cloud.calls == 1
    assert response.status_code == 503
    assert repo.known_devices() == ["dev-old"]


@pytest.mark.parametrize(("path", "body"), ROUTES)
def test_restoring_the_key_recovers_without_a_restart(
    client: TestClient, repo: DeviceRepository, path: str, body: dict[str, str]
) -> None:
    repo.key_path.chmod(0o644)
    assert client.post(path, json=body).status_code == 503
    repo.key_path.chmod(0o600)
    assert client.post(path, json=body).status_code in (200, 201)
    assert repo.known_devices() == ["dev-old", "dev-new"]


def reset_all(repo: DeviceRepository) -> None:
    repo.db_path.unlink()
    repo.key_path.unlink()


def reset_database_and_replace_key(repo: DeviceRepository) -> None:
    repo.db_path.unlink()
    replace(repo.key_path)


def restore_another_backup(repo: DeviceRepository) -> None:
    reset_all(repo)
    DeviceRepository(repo.db_path, repo.key_path).add("dev-backup", "Backup", STORED_KEY)


@pytest.mark.parametrize(
    "change", [reset_all, reset_database_and_replace_key, restore_another_backup]
)
@pytest.mark.parametrize(("path", "body"), ROUTES)
def test_data_replaced_while_running_is_stored_under_the_key_on_disk(
    client: TestClient,
    repo: DeviceRepository,
    change: Callable[[DeviceRepository], None],
    path: str,
    body: dict[str, str],
) -> None:
    change(repo)
    assert client.post(path, json=body).status_code in (200, 201)
    restarted = DeviceRepository(repo.db_path, repo.key_path)
    restarted.verify()
    assert restarted.local_key_for_driver("dev-new") == NEW_KEY


@pytest.mark.parametrize(("path", "body"), ROUTES)
def test_bad_key_file_with_an_empty_database_is_503(
    tmp_path: Path, cloud: CountingCloud, path: str, body: dict[str, str]
) -> None:
    repo = DeviceRepository(tmp_path / "smarthouse.db", tmp_path / "master.key")
    garble(repo.key_path)
    repo.key_path.chmod(0o600)
    app = create_app(
        FakeDriver(),
        ConfigStore(tmp_path / "config.yaml"),
        known_devices=repo.known_devices,
        device_repository=repo,
        cloud_client=cloud,
    )
    with TestClient(app) as c:
        assert c.post(path, json=body).status_code == 503
    assert repo.known_devices() == []
