"""DELETE /api/devices/{id}: logical removal (issue #58, ADR-12)."""

import logging
import sqlite3
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from urllib.parse import quote

import pytest
from fastapi.testclient import TestClient

from smarthouse.config import ConfigStore
from smarthouse.devices import DeviceRepository
from smarthouse.drivers.fake import FakeDriver
from smarthouse.events import Event
from smarthouse.main import create_app
from smarthouse.onboarding import CloudCredentials, CloudDevice

KEY_A = "sentinel-key-a-1111"
KEY_B = "sentinel-key-b-2222"
KEY_NEW = "sentinel-key-new-3333"
CREDS = {"access_id": "sentinel-id", "secret": "sentinel-secret", "region": "eu"}
YAML = """\
rooms:
  - id: sala
    name: Sala
    lamps:
      - id: teto
        name: Teto
        device: dev-a
      - id: abajur
        name: Abajur
        device: dev-b
"""


class OneLampCloud:
    def fetch_devices(self, credentials: CloudCredentials) -> list[CloudDevice]:
        return [CloudDevice(id="dev-a", name="Teto", local_key=KEY_NEW, category="dj", sub=False)]


@pytest.fixture
def repo(tmp_path: Path) -> DeviceRepository:
    repo = DeviceRepository(tmp_path / "smarthouse.db", tmp_path / "master.key")
    repo.add("dev-a", "Teto", KEY_A)
    repo.add("dev-b", "Abajur", KEY_B)
    return repo


@pytest.fixture
def store(tmp_path: Path) -> ConfigStore:
    store = ConfigStore(tmp_path / "config.yaml")
    store.path.write_text(YAML)
    return store


@pytest.fixture
def client(repo: DeviceRepository, store: ConfigStore) -> Iterator[TestClient]:
    driver = FakeDriver()
    driver.register("dev-a")
    driver.register("dev-b")
    app = create_app(
        driver,
        store,
        known_devices=repo.known_devices,
        device_repository=repo,
        cloud_client=OneLampCloud(),
        reconnect_tick=3600,
    )
    with TestClient(app) as c:
        yield c


def lamps(client: TestClient) -> dict[str, dict[str, Any]]:
    [room] = client.get("/api/state").json()["rooms"]
    return {lamp["id"]: lamp for lamp in room["lamps"]}


def test_remove_hides_the_lamp_and_leaves_the_yaml(
    client: TestClient,
    repo: DeviceRepository,
    store: ConfigStore,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    response = client.delete("/api/devices/dev-a")
    assert (response.status_code, response.content) == (204, b"")

    assert repo.known_devices() == ["dev-b"]
    assert list(client.app.state.state_store.snapshot()) == ["dev-b"]  # type: ignore[attr-defined]
    assert client.get("/api/onboarding/status").json()["device_count"] == 1
    # Still in the YAML: shown offline, refused by commands, reported by validation.
    assert store.path.read_text() == YAML
    assert (lamps(client)["teto"]["online"], lamps(client)["abajur"]["online"]) == (False, True)
    command = client.post("/api/lamps/teto/command", json={"power": True})
    assert (command.status_code, command.json()) == (409, {"detail": "lamp offline"})
    report = client.post("/api/config/validate", json={"text": YAML}).json()
    assert report["valid"] is False
    [issue] = report["issues"]
    assert "dev-a" in issue["message"]
    for key in (KEY_A, KEY_B):
        assert key not in caplog.text


def test_open_clients_are_told_the_lamp_went_offline(client: TestClient) -> None:
    app: Any = client.app
    events: list[Event] = []
    app.state.event_bus.publish = events.append
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(type(app.state.event_bus), "subscriber_count", property(lambda _: 1))
        assert client.delete("/api/devices/dev-a").status_code == 204
    updated = [e.data for e in events if e.name == "lamp.updated"]
    assert [(d["id"], d["online"]) for d in updated] == [("teto", False)]


@pytest.mark.parametrize("device_id", ["ghost", "dev-a"])
def test_unknown_or_already_removed_is_404(client: TestClient, device_id: str) -> None:
    if device_id == "dev-a":
        assert client.delete("/api/devices/dev-a").status_code == 204
    response = client.delete(f"/api/devices/{device_id}")
    assert (response.status_code, response.json()) == (404, {"detail": "device not found"})


def test_registering_a_removed_id_again_fixes_a_wrong_key(
    client: TestClient, repo: DeviceRepository
) -> None:
    body = {"id": "dev-a", "name": "Teto novo", "local_key": KEY_NEW}
    assert client.post("/api/devices", json=body).status_code == 409
    client.delete("/api/devices/dev-a")
    response = client.post("/api/devices", json=body)
    assert response.status_code == 201
    assert response.json()["name"] == "Teto novo"
    assert repo.local_key_for_driver("dev-a") == KEY_NEW
    assert lamps(client)["teto"]["online"] is True


def test_a_cloud_import_brings_a_removed_lamp_back(
    client: TestClient, repo: DeviceRepository
) -> None:
    client.delete("/api/devices/dev-a")
    body = client.post("/api/onboarding/import", json=CREDS).json()
    assert [d["id"] for d in body["imported"]] == ["dev-a"]
    assert repo.local_key_for_driver("dev-a") == KEY_NEW
    assert lamps(client)["teto"]["online"] is True


@pytest.mark.parametrize("odd", ["with/slash", "com espaço", "a?b#c"])
def test_a_mistyped_id_can_be_removed(client: TestClient, repo: DeviceRepository, odd: str) -> None:
    repo.add(odd, "Errada", KEY_A)
    assert client.delete(f"/api/devices/{quote(odd, safe='')}").status_code == 204
    assert odd not in repo.known_devices()


def test_removal_does_not_need_the_master_key(client: TestClient, repo: DeviceRepository) -> None:
    repo.key_path.unlink()
    assert client.delete("/api/devices/dev-a").status_code == 204


def test_unusable_store_is_503(client: TestClient, repo: DeviceRepository) -> None:
    with sqlite3.connect(repo.db_path) as conn:
        conn.execute("PRAGMA user_version = 99")
    response = client.delete("/api/devices/dev-a")
    assert (response.status_code, response.json()) == (503, {"detail": "device store unavailable"})


def test_without_a_repository_is_503(store: ConfigStore) -> None:
    app = create_app(FakeDriver(), store, known_devices=lambda: [])
    with TestClient(app) as c:
        assert c.delete("/api/devices/dev-a").status_code == 503
