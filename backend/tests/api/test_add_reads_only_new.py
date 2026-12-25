"""Adding or importing a lamp reads that lamp only (issue #48)."""

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from smarthouse.config import ConfigStore
from smarthouse.devices import DeviceRepository
from smarthouse.drivers import LampState
from smarthouse.drivers.fake import FakeDriver
from smarthouse.main import create_app
from smarthouse.onboarding import CloudCredentials, CloudDevice

CREDS = {"access_id": "sentinel-id", "secret": "sentinel-secret", "region": "eu"}
DEVICE = {"id": "dev-new", "name": "New", "local_key": "sentinel-key"}
ROUTES = [("/api/devices", DEVICE, 201), ("/api/onboarding/import", CREDS, 200)]


class ReadingDriver(FakeDriver):
    def __init__(self) -> None:
        super().__init__()
        self.reads: list[str] = []

    async def get_state(self, device_id: str) -> LampState:
        self.reads.append(device_id)
        return await super().get_state(device_id)


class OneLampCloud:
    def fetch_devices(self, credentials: CloudCredentials) -> list[CloudDevice]:
        return [
            CloudDevice(id="dev-new", name="New", local_key="k", category="dj", sub=False),
            CloudDevice(id="dev-old", name="Old", local_key="k", category="dj", sub=False),
        ]


@pytest.fixture
def driver() -> ReadingDriver:
    driver = ReadingDriver()
    driver.register("dev-old")
    driver.register("dev-new")
    return driver


@pytest.fixture
def client(driver: ReadingDriver, tmp_path: Path) -> Iterator[TestClient]:
    repo = DeviceRepository(tmp_path / "smarthouse.db", tmp_path / "master.key")
    repo.add("dev-old", "Old", "k")
    app = create_app(
        driver,
        ConfigStore(tmp_path / "config.yaml"),
        known_devices=repo.known_devices,
        device_repository=repo,
        cloud_client=OneLampCloud(),
        # A hung read is only given up after this, twice: the test would hang if waited for.
        driver_timeout=30,
        reconnect_tick=3600,
    )
    with TestClient(app) as c:
        yield c


def online(client: TestClient) -> dict[str, bool]:
    states = client.app.state.state_store.snapshot()  # type: ignore[attr-defined]
    return {device_id: state.online for device_id, state in states.items()}


@pytest.mark.parametrize(("path", "body", "status"), ROUTES)
def test_only_the_new_lamp_is_read_even_with_another_one_hanging(
    client: TestClient, driver: ReadingDriver, path: str, body: dict[str, str], status: int
) -> None:
    driver.reads.clear()
    driver.hang_next("dev-old")
    assert client.post(path, json=body).status_code == status
    assert driver.reads == ["dev-new"]
    assert online(client) == {"dev-old": True, "dev-new": True}


@pytest.mark.parametrize(("path", "body", "status"), ROUTES)
def test_an_unreachable_new_lamp_shows_up_offline(
    client: TestClient, driver: ReadingDriver, path: str, body: dict[str, str], status: int
) -> None:
    driver.set_online("dev-new", False)
    assert client.post(path, json=body).status_code == status
    assert online(client) == {"dev-old": True, "dev-new": False}
