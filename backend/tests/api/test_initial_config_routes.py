"""Initial YAML written at the end of onboarding (PRD 01, section 3; issue #35)."""

import logging
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from smarthouse.config import ConfigStore, validate_config
from smarthouse.devices import DeviceRepository
from smarthouse.drivers.fake import FakeDriver
from smarthouse.events import Event
from smarthouse.main import create_app
from smarthouse.onboarding import CloudCredentials, CloudDevice

# Fake values only: never a real Tuya credential or local_key.
CREDS = {"access_id": "sentinel-access-id-7f3a", "secret": "sentinel-secret-9c1d", "region": "eu"}
KEY_A = "sentinel-key-a-1111"
KEY_B = "sentinel-key-b-2222"
KEY_M = "sentinel-key-m-3333"
EXISTING = "# mine\nrooms: []\n"


class FakeCloud:
    def __init__(self, devices: list[CloudDevice]) -> None:
        self.devices = devices

    def fetch_devices(self, credentials: CloudCredentials) -> list[CloudDevice]:
        return list(self.devices)


@pytest.fixture
def repo(tmp_path: Path) -> DeviceRepository:
    return DeviceRepository(tmp_path / "data" / "smarthouse.db", tmp_path / "data" / "master.key")


@pytest.fixture
def store(tmp_path: Path) -> ConfigStore:
    return ConfigStore(tmp_path / "data" / "config.yaml")


@pytest.fixture
def cloud() -> FakeCloud:
    return FakeCloud(
        [
            CloudDevice(
                id="dev-a", name="Lâmpada da Sala", local_key=KEY_A, category="dj", sub=False
            ),
            CloudDevice(
                id="dev-b", name="Lâmpada da sala", local_key=KEY_B, category="dd", sub=False
            ),
            CloudDevice(id="plug", name="Tomada", local_key="k", category="cz", sub=False),
        ]
    )


@pytest.fixture
def events() -> list[Event]:
    return []


@pytest.fixture
def client(
    repo: DeviceRepository, store: ConfigStore, cloud: FakeCloud, events: list[Event]
) -> Iterator[Any]:
    app = create_app(
        FakeDriver(),
        store,
        known_devices=repo.known_devices,
        device_repository=repo,
        cloud_client=cloud,
    )
    bus = app.state.event_bus
    real = bus.publish

    def record(event: Event) -> None:
        events.append(event)
        real(event)

    bus.publish = record
    with TestClient(app) as c:
        yield c


def reloaded(events: list[Event]) -> list[Event]:
    return [e for e in events if e.name == "config.reloaded"]


def test_import_writes_initial_yaml_and_the_app_serves_it(
    client: TestClient, store: ConfigStore, repo: DeviceRepository, events: list[Event]
) -> None:
    response = client.post("/api/onboarding/import", json=CREDS)
    assert response.status_code == 200
    assert response.json()["initial_config"] == "created"

    text = store.read_text()
    assert text is not None
    result = validate_config(text, repo.known_devices())
    assert result.issues == [] and result.unassigned == []
    assert result.config is not None
    (room,) = result.config.rooms
    assert (room.id, room.name) == ("casa", "Casa")
    assert [(lamp.id, lamp.device) for lamp in room.lamps] == [
        ("lampada-da-sala", "dev-a"),
        ("lampada-da-sala-2", "dev-b"),
    ]
    for secret in (KEY_A, KEY_B, CREDS["access_id"], CREDS["secret"]):
        assert secret not in text

    assert client.get("/api/config").json() == {"text": text}
    state = client.get("/api/state")
    assert state.status_code == 200
    rooms = state.json()["rooms"]
    assert [r["id"] for r in rooms] == ["casa"]
    assert [lamp["id"] for lamp in rooms[0]["lamps"]] == ["lampada-da-sala", "lampada-da-sala-2"]
    assert client.get("/api/onboarding/status").json() == {
        "device_count": 2,
        "has_config": True,
        "onboarded": True,
    }

    (event,) = reloaded(events)
    assert list(event.data) == ["at"]


def test_initial_yaml_includes_manual_devices_added_before(
    client: TestClient, store: ConfigStore
) -> None:
    store_body = {"id": "dev-m", "name": "Abajur", "local_key": KEY_M}
    assert client.post("/api/devices", json=store_body).status_code == 201
    store.path.unlink()  # the manual add created it; start over to test the import
    assert client.post("/api/onboarding/import", json=CREDS).json()["initial_config"] == "created"
    text = store.read_text()
    assert text is not None
    config = validate_config(text, ["dev-m", "dev-a", "dev-b"]).config
    assert config is not None
    assert [lamp.device for lamp in config.rooms[0].lamps] == ["dev-m", "dev-a", "dev-b"]


def test_existing_config_is_left_untouched_and_no_event(
    client: TestClient, store: ConfigStore, events: list[Event]
) -> None:
    store.path.parent.mkdir(parents=True, exist_ok=True)
    store.path.write_text(EXISTING)
    response = client.post("/api/onboarding/import", json=CREDS)
    assert response.status_code == 200
    assert response.json()["initial_config"] == "exists"
    assert store.path.read_bytes() == EXISTING.encode()
    assert not store.backup_path.exists()
    assert reloaded(events) == []


def test_reimport_without_config_heals_it(
    client: TestClient, store: ConfigStore, events: list[Event]
) -> None:
    assert client.post("/api/onboarding/import", json=CREDS).status_code == 200
    first = store.read_text()
    store.path.unlink()
    body = client.post("/api/onboarding/import", json=CREDS).json()
    assert body["imported"] == []
    assert body["initial_config"] == "created"
    assert store.read_text() == first
    assert len(reloaded(events)) == 2


def test_empty_repository_skips_the_config(
    client: TestClient, store: ConfigStore, cloud: FakeCloud, events: list[Event]
) -> None:
    cloud.devices = []
    body = client.post("/api/onboarding/import", json=CREDS).json()
    assert body == {
        "imported": [],
        "updated": [],
        "skipped": [],
        "initial_config": "skipped",
    }
    assert not store.path.exists()
    assert reloaded(events) == []


def test_failed_write_keeps_the_import_result(
    client: TestClient,
    store: ConfigStore,
    repo: DeviceRepository,
    events: list[Event],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    def broken(self: ConfigStore, text: str, known: Any) -> bool:
        raise OSError("disk on fire")

    monkeypatch.setattr(ConfigStore, "create", broken)
    with caplog.at_level(logging.DEBUG):
        response = client.post("/api/onboarding/import", json=CREDS)
    assert response.status_code == 200
    body = response.json()
    assert body["initial_config"] == "failed"
    assert [d["id"] for d in body["imported"]] == ["dev-a", "dev-b"]
    assert repo.known_devices() == ["dev-a", "dev-b"]
    assert not store.path.exists()
    assert reloaded(events) == []
    logged = "\n".join(
        r.getMessage() + (r.exc_text or "")
        for r in caplog.records
        if r.name == "smarthouse.api.config"
    )
    assert "initial config" in logged
    for leak in ("Lâmpada", "dev-a", KEY_A, "disk on fire"):
        assert leak not in logged


def test_manual_device_creates_the_initial_config_and_says_so(
    client: TestClient, store: ConfigStore, events: list[Event]
) -> None:
    response = client.post(
        "/api/devices", json={"id": "dev-m", "name": "Abajur", "local_key": KEY_M}
    )
    assert response.status_code == 201
    assert set(response.json()) == {"id", "name", "ip", "version", "created_at", "initial_config"}
    assert response.json()["initial_config"] == "created"
    text = store.read_text()
    assert text is not None
    assert "abajur" in text and KEY_M not in text
    assert len(reloaded(events)) == 1
    assert client.get("/api/state").status_code == 200

    # A second manual device does not rewrite the config.
    second = {"id": "dev-n", "name": "Teto", "local_key": KEY_M}
    again = client.post("/api/devices", json=second)
    assert again.status_code == 201
    assert again.json()["initial_config"] == "exists"
    assert store.read_text() == text
    assert len(reloaded(events)) == 1


def test_manual_device_is_kept_and_the_failed_config_is_told(
    client: TestClient,
    store: ConfigStore,
    repo: DeviceRepository,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def broken(self: ConfigStore, text: str, known: Any) -> bool:
        raise OSError("disk on fire")

    monkeypatch.setattr(ConfigStore, "create", broken)
    response = client.post(
        "/api/devices", json={"id": "dev-m", "name": "Abajur", "local_key": KEY_M}
    )
    assert response.status_code == 201
    assert response.json()["initial_config"] == "failed"
    assert KEY_M not in response.text and "disk on fire" not in response.text
    assert repo.known_devices() == ["dev-m"]
    assert not store.path.exists()


def test_retry_creates_the_config_that_failed_without_sending_the_device_again(
    client: TestClient,
    store: ConfigStore,
    events: list[Event],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def broken(self: ConfigStore, text: str, known: Any) -> bool:
        raise OSError("disk on fire")

    with monkeypatch.context() as patch:
        patch.setattr(ConfigStore, "create", broken)
        device = {"id": "dev-m", "name": "Abajur", "local_key": KEY_M}
        assert client.post("/api/devices", json=device).json()["initial_config"] == "failed"
        still = client.post("/api/onboarding/config")
        assert (still.status_code, still.json()) == (200, {"initial_config": "failed"})
        assert "disk on fire" not in still.text

    retry = client.post("/api/onboarding/config")
    assert (retry.status_code, retry.json()) == (200, {"initial_config": "created"})
    text = store.read_text()
    assert text is not None
    config = validate_config(text, ["dev-m"]).config
    assert config is not None
    assert [(r.id, [lamp.device for lamp in r.lamps]) for r in config.rooms] == [
        ("casa", ["dev-m"])
    ]
    assert KEY_M not in text
    assert len(reloaded(events)) == 1
    assert client.get("/api/onboarding/status").json()["onboarded"] is True


def test_retry_never_overwrites_a_config(
    client: TestClient, store: ConfigStore, events: list[Event]
) -> None:
    store.path.parent.mkdir(parents=True, exist_ok=True)
    store.path.write_text(EXISTING)
    device = {"id": "dev-m", "name": "Abajur", "local_key": KEY_M}
    assert client.post("/api/devices", json=device).status_code == 201
    assert client.post("/api/onboarding/config").json() == {"initial_config": "exists"}
    assert store.path.read_bytes() == EXISTING.encode()
    assert reloaded(events) == []


def test_retry_with_no_device_writes_nothing(client: TestClient, store: ConfigStore) -> None:
    assert client.post("/api/onboarding/config").json() == {"initial_config": "skipped"}
    assert not store.path.exists()


def test_retry_without_a_device_store_is_503(store: ConfigStore) -> None:
    with TestClient(create_app(FakeDriver(), store, known_devices=lambda: [])) as client:
        response = client.post("/api/onboarding/config")
    assert response.status_code == 503
    assert response.json() == {"detail": "device store unavailable"}
