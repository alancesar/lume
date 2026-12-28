"""Onboarding and manual device routes (PRD 01, sections 3 and 6; ADR-04, ADR-11)."""

import logging
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from smarthouse.config import ConfigStore
from smarthouse.devices import DeviceRepository
from smarthouse.drivers.fake import FakeDriver
from smarthouse.main import create_app
from smarthouse.onboarding import (
    CloudAuthError,
    CloudCredentials,
    CloudDevice,
    CloudImportRunner,
    CloudUnavailableError,
)

# Fake values only: never a real Tuya credential or local_key.
ACCESS_ID = "sentinel-access-id-7f3a"
SECRET = "sentinel-cloud-secret-9c1d"
KEY_A = "sentinel-key-a-1111"
KEY_B = "sentinel-key-b-2222"
KEY_ROTATED = "sentinel-key-rotated-4444"
KEY_MANUAL = "sentinel-key-manual-3333"

CREDS = {"access_id": ACCESS_ID, "secret": SECRET, "region": "eu"}


def lamp(device_id: str, key: str, *, category: str = "dj", sub: bool = False) -> CloudDevice:
    return CloudDevice(
        id=device_id, name=f"Lamp {device_id}", local_key=key, category=category, sub=sub
    )


class FakeCloud:
    """Records the calls; returns `devices` or raises `error`."""

    def __init__(self, devices: list[CloudDevice] | None = None) -> None:
        self.devices = devices or []
        self.error: Exception | None = None
        self.calls: list[CloudCredentials] = []

    def fetch_devices(self, credentials: CloudCredentials) -> list[CloudDevice]:
        self.calls.append(credentials)
        if self.error is not None:
            raise self.error
        return list(self.devices)


@pytest.fixture
def repo(tmp_path: Path) -> DeviceRepository:
    return DeviceRepository(tmp_path / "data" / "smarthouse.db", tmp_path / "data" / "master.key")


@pytest.fixture
def config_store(tmp_path: Path) -> ConfigStore:
    return ConfigStore(tmp_path / "config.yaml")


@pytest.fixture
def cloud() -> FakeCloud:
    return FakeCloud([lamp("dev-a", KEY_A), lamp("dev-b", KEY_B)])


@pytest.fixture
def client(repo: DeviceRepository, config_store: ConfigStore, cloud: FakeCloud) -> Iterator[Any]:
    app = create_app(
        FakeDriver(),
        config_store,
        known_devices=repo.known_devices,
        device_repository=repo,
        cloud_client=cloud,
    )
    with TestClient(app) as c:
        yield c


def manual(**overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {"id": "dev-m", "name": "Desk", "local_key": KEY_MANUAL}
    body.update(overrides)
    return body


def assert_report(response: Any, status: int = 422) -> list[dict[str, Any]]:
    assert response.status_code == status
    body = response.json()
    assert body["valid"] is False
    assert body["unassigned"] == []
    issues: list[dict[str, Any]] = body["issues"]
    assert issues
    for issue in issues:
        assert issue["line"] is None
        assert issue["column"] is None
    return issues


# --- status ---------------------------------------------------------------


def test_status_before_onboarding(client: TestClient) -> None:
    response = client.get("/api/onboarding/status")
    assert response.status_code == 200
    assert response.json() == {"device_count": 0, "has_config": False, "onboarded": False}


def test_status_counts_devices_and_sees_the_config(
    client: TestClient, config_store: ConfigStore
) -> None:
    assert client.get("/api/onboarding/status").json()["has_config"] is False
    # The import writes the initial YAML (issue #35), so the config now exists.
    assert client.post("/api/onboarding/import", json=CREDS).status_code == 200
    assert client.get("/api/onboarding/status").json() == {
        "device_count": 2,
        "has_config": True,
        "onboarded": True,
    }
    # Devices without a config are not onboarded.
    config_store.path.unlink()
    assert client.get("/api/onboarding/status").json() == {
        "device_count": 2,
        "has_config": False,
        "onboarded": False,
    }
    config_store.path.write_text("rooms: []\n")
    assert client.get("/api/onboarding/status").json() == {
        "device_count": 2,
        "has_config": True,
        "onboarded": True,
    }


# --- import ---------------------------------------------------------------


def test_import_stores_lamps_and_lists_them_without_keys(
    client: TestClient, cloud: FakeCloud, repo: DeviceRepository
) -> None:
    response = client.post("/api/onboarding/import", json=CREDS)
    assert response.status_code == 200
    body = response.json()
    assert [d["id"] for d in body["imported"]] == ["dev-a", "dev-b"]
    assert body["skipped"] == []
    first = body["imported"][0]
    assert set(first) == {"id", "name", "ip", "version", "created_at"}
    assert first["name"] == "Lamp dev-a"
    assert first["ip"] is None
    assert repo.known_devices() == ["dev-a", "dev-b"]
    assert repo.local_key_for_driver("dev-a") == KEY_A
    assert repo.local_key_for_driver("dev-b") == KEY_B
    [creds] = cloud.calls
    assert creds.access_id.get_secret_value() == ACCESS_ID
    assert creds.secret.get_secret_value() == SECRET
    assert creds.region == "eu"


def test_import_makes_the_new_lamps_known_to_the_state(client: TestClient) -> None:
    client.post("/api/onboarding/import", json=CREDS)
    state_store = client.app.state.state_store  # type: ignore[attr-defined]
    assert set(state_store.snapshot()) == {"dev-a", "dev-b"}


def test_import_reports_every_filtered_device(client: TestClient, cloud: FakeCloud) -> None:
    cloud.devices = [
        lamp("light", KEY_A),
        lamp("strip", KEY_B, category="dd"),
        lamp("filament", "k-filament", category="dsd"),
        lamp("plug", "k-plug", category="cz"),
        lamp("child", "k-child", sub=True),
        lamp("nokey", ""),
        CloudDevice(id="noname", name="  ", local_key="k-noname", category="dj", sub=False),
        CloudDevice(id="nocat", name="No category", local_key="k-nocat", category=None, sub=False),
        CloudDevice(id="", name="Ghost", local_key="k-ghost", category="dj", sub=False),
    ]
    body = client.post("/api/onboarding/import", json=CREDS).json()
    assert [d["id"] for d in body["imported"]] == ["light", "strip", "filament", "noname"]
    assert [d["name"] for d in body["imported"]][3] == "noname"
    assert body["skipped"] == [
        {"id": "plug", "name": "Lamp plug", "reason": "not_a_light"},
        {"id": "child", "name": "Lamp child", "reason": "sub_device"},
        {"id": "nokey", "name": "Lamp nokey", "reason": "no_local_key"},
        {"id": "nocat", "name": "No category", "reason": "not_a_light"},
        {"id": "", "name": "Ghost", "reason": "invalid"},
    ]


def test_reimport_updates_only_the_keys_that_changed(
    client: TestClient,
    cloud: FakeCloud,
    repo: DeviceRepository,
    caplog: pytest.LogCaptureFixture,
) -> None:
    client.post("/api/onboarding/import", json=CREDS)
    before = repo.get("dev-a")
    cloud.devices = [
        CloudDevice(id="dev-a", name="Renamed", local_key=KEY_ROTATED, category="dj", sub=False),
        lamp("dev-b", KEY_B),
        lamp("dev-c", "k-c"),
    ]
    caplog.set_level(logging.DEBUG)
    response = client.post("/api/onboarding/import", json=CREDS)
    body = response.json()
    assert [d["id"] for d in body["imported"]] == ["dev-c"]
    assert body["skipped"] == [{"id": "dev-b", "name": "Lamp dev-b", "reason": "exists"}]
    [updated] = body["updated"]
    # Only the key changes: the name the owner sees stays.
    assert set(updated) == {"id", "name", "ip", "version", "created_at"}
    assert (updated["id"], updated["name"]) == ("dev-a", before.name)
    # The app's own repository, which the driver reads, gives the new key at once.
    assert repo.local_key_for_driver("dev-a") == KEY_ROTATED
    assert repo.local_key_for_driver("dev-b") == KEY_B
    for key in (KEY_A, KEY_B, KEY_ROTATED):
        assert key not in response.text
        assert key not in caplog.text


def test_a_cloud_lamp_without_a_key_keeps_the_stored_one(
    client: TestClient, cloud: FakeCloud, repo: DeviceRepository
) -> None:
    client.post("/api/onboarding/import", json=CREDS)
    cloud.devices = [lamp("dev-a", " ")]
    body = client.post("/api/onboarding/import", json=CREDS).json()
    assert body["updated"] == []
    assert body["skipped"][0]["reason"] == "no_local_key"
    assert repo.local_key_for_driver("dev-a") == KEY_A


def test_import_rejected_credentials_are_a_generic_422(
    client: TestClient, cloud: FakeCloud, repo: DeviceRepository
) -> None:
    cloud.error = CloudAuthError()
    issues = assert_report(client.post("/api/onboarding/import", json=CREDS))
    assert len(issues) == 1
    assert issues[0]["path"] == []
    assert "rejected" in issues[0]["message"]
    assert repo.known_devices() == []


def test_import_cloud_failure_is_502(
    client: TestClient, cloud: FakeCloud, repo: DeviceRepository
) -> None:
    cloud.error = CloudUnavailableError()
    response = client.post("/api/onboarding/import", json=CREDS)
    assert response.status_code == 502
    assert response.json() == {"detail": "tuya cloud request failed"}
    assert repo.known_devices() == []


@pytest.mark.parametrize(
    ("body", "path"),
    [
        ({"secret": SECRET, "region": "eu"}, ["access_id"]),
        ({**CREDS, "access_id": ""}, ["access_id"]),
        ({**CREDS, "secret": "   "}, ["secret"]),
        ({**CREDS, "region": "mars"}, ["region"]),
        ({**CREDS, "extra": "x"}, ["extra"]),
    ],
)
def test_import_bad_body_is_a_config_report(
    client: TestClient, cloud: FakeCloud, body: dict[str, Any], path: list[str]
) -> None:
    issues = assert_report(client.post("/api/onboarding/import", json=body))
    assert issues[0]["path"] == path
    assert cloud.calls == []


def test_import_without_a_cloud_client_is_503(
    repo: DeviceRepository, config_store: ConfigStore
) -> None:
    app = create_app(
        FakeDriver(), config_store, known_devices=repo.known_devices, device_repository=repo
    )
    with TestClient(app) as c:
        assert c.post("/api/onboarding/import", json=CREDS).status_code == 503


class BlockingCloud(FakeCloud):
    """Never answers until `release` is set, like a cloud that hangs."""

    def __init__(self) -> None:
        super().__init__([lamp("dev-a", KEY_A)])
        self.release = threading.Event()
        self.started = threading.Event()

    def fetch_devices(self, credentials: CloudCredentials) -> list[CloudDevice]:
        self.started.set()
        self.release.wait(timeout=10)
        return super().fetch_devices(credentials)


def test_hung_cloud_is_502_within_the_timeout_and_one_call_at_a_time(
    repo: DeviceRepository, config_store: ConfigStore
) -> None:
    cloud = BlockingCloud()
    app = create_app(
        FakeDriver(),
        config_store,
        known_devices=repo.known_devices,
        device_repository=repo,
        cloud_client=cloud,
        cloud_timeout=0.05,
    )
    with TestClient(app) as c:
        try:
            began = time.monotonic()
            response = c.post("/api/onboarding/import", json=CREDS)
            assert time.monotonic() - began < 2
            assert response.status_code == 502
            assert response.json() == {"detail": "tuya cloud request failed"}
            assert cloud.started.is_set()
            # The stuck call still holds the only slot: no second thread.
            busy = c.post("/api/onboarding/import", json=CREDS)
            assert busy.status_code == 503
            assert busy.json() == {"detail": "cloud import in progress"}
            assert len(cloud.calls) == 0
            # The shared thread pool is not starved.
            assert c.get("/api/onboarding/status").status_code == 200
        finally:
            cloud.release.set()
        runner = app.state.cloud_runner
        deadline = time.monotonic() + 5
        while runner.busy and time.monotonic() < deadline:
            time.sleep(0.01)
        assert not runner.busy
        # The late answer of the timed-out call is dropped, not stored.
        assert repo.known_devices() == []
        again = c.post("/api/onboarding/import", json=CREDS)
        assert again.status_code == 200
        assert repo.known_devices() == ["dev-a"]


def test_import_works_again_after_a_cloud_call_that_never_returns(
    repo: DeviceRepository, config_store: ConfigStore
) -> None:
    hung = BlockingCloud()
    app = create_app(
        FakeDriver(),
        config_store,
        known_devices=repo.known_devices,
        device_repository=repo,
        cloud_client=hung,
    )
    runner = CloudImportRunner(hung, timeout=0.05, abandon_after=0.1)
    app.state.cloud_runner = runner
    with TestClient(app) as c:
        try:
            assert c.post("/api/onboarding/import", json=CREDS).status_code == 502
            time.sleep(0.1)
            runner.client = FakeCloud([lamp("dev-b", KEY_B)])
            assert c.post("/api/onboarding/import", json=CREDS).status_code == 200
            assert runner.abandoned == 1
        finally:
            hung.release.set()
        deadline = time.monotonic() + 5
        while runner.abandoned and time.monotonic() < deadline:
            time.sleep(0.01)
        assert runner.abandoned == 0
        assert len(hung.calls) == 1  # it did answer, late, with dev-a
        assert repo.known_devices() == ["dev-b"]


# --- remembered credentials (ADR-17) ----------------------------------------


def saved(client: TestClient) -> Any:
    response = client.get("/api/onboarding/credentials")
    assert response.status_code == 200
    return response.json()


NOT_SAVED = {"saved": False, "region": None}


def test_credentials_are_not_saved_by_default(client: TestClient, repo: DeviceRepository) -> None:
    assert client.post("/api/onboarding/import", json=CREDS).status_code == 200
    assert client.post("/api/onboarding/import", json={**CREDS, "remember": False}).is_success
    assert saved(client) == NOT_SAVED
    assert repo.cloud_credentials() is None
    response = client.post("/api/onboarding/import/saved")
    assert response.status_code == 404
    assert response.json() == {"detail": "no saved credentials"}


def test_remembered_credentials_import_again_without_a_body(
    client: TestClient, cloud: FakeCloud, repo: DeviceRepository
) -> None:
    assert client.post("/api/onboarding/import", json={**CREDS, "remember": True}).is_success
    assert saved(client) == {"saved": True, "region": "eu"}
    cloud.devices = [lamp("dev-a", KEY_ROTATED), lamp("dev-c", "k-c")]
    response = client.post("/api/onboarding/import/saved")
    assert response.status_code == 200
    assert [d["id"] for d in response.json()["imported"]] == ["dev-c"]
    assert [d["id"] for d in response.json()["updated"]] == ["dev-a"]
    assert repo.local_key_for_driver("dev-a") == KEY_ROTATED
    first, second = cloud.calls
    assert first == second


def test_a_one_off_import_keeps_the_saved_credentials(client: TestClient) -> None:
    client.post("/api/onboarding/import", json={**CREDS, "remember": True})
    client.post("/api/onboarding/import", json={**CREDS, "region": "us"})
    assert saved(client)["region"] == "eu"
    client.post("/api/onboarding/import", json={**CREDS, "region": "us", "remember": True})
    assert saved(client)["region"] == "us"


@pytest.mark.parametrize("error", [CloudAuthError(), CloudUnavailableError()])
def test_credentials_the_cloud_did_not_accept_are_not_saved(
    client: TestClient, cloud: FakeCloud, error: Exception
) -> None:
    cloud.error = error
    client.post("/api/onboarding/import", json={**CREDS, "remember": True})
    assert saved(client) == NOT_SAVED


def test_a_rejection_keeps_the_saved_credentials(client: TestClient, cloud: FakeCloud) -> None:
    client.post("/api/onboarding/import", json={**CREDS, "remember": True})
    cloud.error = CloudAuthError()
    assert_report(client.post("/api/onboarding/import/saved"))
    assert saved(client)["saved"] is True


def test_forgetting_erases_the_credentials_and_keeps_the_lamps(
    client: TestClient, repo: DeviceRepository
) -> None:
    client.post("/api/onboarding/import", json={**CREDS, "remember": True})
    for _ in range(2):  # the second time there is nothing left
        assert client.delete("/api/onboarding/credentials").status_code == 204
    assert saved(client) == NOT_SAVED
    assert client.post("/api/onboarding/import/saved").status_code == 404
    assert repo.local_key_for_driver("dev-a") == KEY_A


def test_a_lost_master_key_is_503_but_the_credentials_can_be_forgotten(
    client: TestClient, cloud: FakeCloud, repo: DeviceRepository
) -> None:
    client.post("/api/onboarding/import", json={**CREDS, "remember": True})
    repo.key_path.unlink()
    response = client.post("/api/onboarding/import/saved")
    assert response.status_code == 503
    assert response.json() == {"detail": "device store unavailable"}
    assert len(cloud.calls) == 1
    assert client.delete("/api/onboarding/credentials").status_code == 204
    assert saved(client) == NOT_SAVED


# --- manual registration --------------------------------------------------


def test_manual_add_stores_the_device_and_returns_it_without_key(
    client: TestClient, repo: DeviceRepository
) -> None:
    response = client.post("/api/devices", json=manual(ip="192.168.1.20", version="3.3"))
    assert response.status_code == 201
    body = response.json()
    assert set(body) == {"id", "name", "ip", "version", "created_at", "initial_config"}
    assert (body["id"], body["name"], body["ip"], body["version"]) == (
        "dev-m",
        "Desk",
        "192.168.1.20",
        "3.3",
    )
    assert repo.local_key_for_driver("dev-m") == KEY_MANUAL
    state_store = client.app.state.state_store  # type: ignore[attr-defined]
    assert "dev-m" in state_store.snapshot()


def test_manual_add_ip_and_version_are_optional(client: TestClient) -> None:
    body = client.post("/api/devices", json=manual()).json()
    assert body["ip"] is None
    assert body["version"] is None


def test_manual_add_duplicate_id_is_409(client: TestClient) -> None:
    assert client.post("/api/devices", json=manual()).status_code == 201
    response = client.post("/api/devices", json=manual(name="Other", local_key="other-key"))
    assert response.status_code == 409
    assert response.json() == {"detail": "device already exists"}


@pytest.mark.parametrize(
    ("overrides", "path"),
    [
        ({"id": ""}, ["id"]),
        ({"id": "  "}, ["id"]),
        ({"name": ""}, ["name"]),
        ({"local_key": ""}, ["local_key"]),
        ({"local_key": "k" * 65}, ["local_key"]),
        ({"ip": "not-an-ip"}, ["ip"]),
        ({"version": "9.9"}, ["version"]),
        ({"local_key": 1234}, ["local_key"]),
    ],
)
def test_manual_add_bad_body_is_a_config_report(
    client: TestClient, repo: DeviceRepository, overrides: dict[str, Any], path: list[str]
) -> None:
    issues = assert_report(client.post("/api/devices", json=manual(**overrides)))
    assert issues[0]["path"] == path
    assert repo.known_devices() == []


def test_manual_add_accepts_a_64_char_key(client: TestClient) -> None:
    assert client.post("/api/devices", json=manual(local_key="k" * 64)).status_code == 201


# --- without a repository -------------------------------------------------


@pytest.mark.parametrize(
    ("method", "url", "body"),
    [
        ("get", "/api/onboarding/status", None),
        ("post", "/api/onboarding/import", CREDS),
        ("post", "/api/onboarding/import/saved", None),
        ("get", "/api/onboarding/credentials", None),
        ("delete", "/api/onboarding/credentials", None),
        ("post", "/api/devices", {"id": "x", "name": "x", "local_key": "x"}),
    ],
)
def test_routes_without_a_repository_are_503(
    config_store: ConfigStore, method: str, url: str, body: dict[str, Any] | None
) -> None:
    app = create_app(FakeDriver(), config_store, known_devices=lambda: [], cloud_client=FakeCloud())
    with TestClient(app) as c:
        response = c.request(method, url, json=body)
    assert response.status_code == 503
    assert response.json() == {"detail": "device store unavailable"}
