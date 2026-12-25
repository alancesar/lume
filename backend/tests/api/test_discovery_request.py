"""Adding or importing a lamp asks for a LAN scan (issue #51)."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from smarthouse.config import ConfigStore
from smarthouse.devices import DeviceRepository
from smarthouse.drivers.fake import FakeDriver
from smarthouse.main import create_app
from smarthouse.onboarding import CloudCredentials, CloudDevice

CREDS = {"access_id": "sentinel-id", "secret": "sentinel-secret", "region": "eu"}


class OneLampCloud:
    key = "k-1"

    def fetch_devices(self, credentials: CloudCredentials) -> list[CloudDevice]:
        return [CloudDevice(id="dev-a", name="A", local_key=self.key, category="dj", sub=False)]


@pytest.mark.parametrize("wired", [True, False])
def test_new_lamps_and_new_keys_ask_for_a_scan(tmp_path: Path, wired: bool) -> None:
    repo = DeviceRepository(tmp_path / "smarthouse.db", tmp_path / "master.key")
    cloud = OneLampCloud()
    asked: list[list[str]] = []
    app = create_app(
        FakeDriver(),
        ConfigStore(tmp_path / "config.yaml"),
        known_devices=repo.known_devices,
        device_repository=repo,
        cloud_client=cloud,
        request_scan=(lambda: asked.append(repo.known_devices())) if wired else None,
    )
    manual = {"id": "dev-m", "name": "M", "local_key": "k-m"}
    with TestClient(app) as client:
        assert client.post("/api/onboarding/import", json=CREDS).status_code == 200
        assert client.post("/api/onboarding/import", json=CREDS).status_code == 200  # nothing new
        assert client.post("/api/devices", json=manual).status_code == 201
        assert client.post("/api/devices", json=manual).status_code == 409
        cloud.key = "k-2"
        assert client.post("/api/onboarding/import", json=CREDS).json()["updated"]
    # Each time the lamp is stored already, so the scan looks for it.
    both = ["dev-a", "dev-m"]
    assert asked == ([["dev-a"], both, both] if wired else [])
