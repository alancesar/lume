from collections.abc import Sequence
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from smarthouse.config import ConfigStore
from smarthouse.devices import DeviceRepository
from smarthouse.drivers.fake import FakeDriver
from smarthouse.drivers.tinytuya_driver import ClientConfig, Discovered, TinyTuyaDriver, TuyaClient
from smarthouse.main import create_app


def make_app(tmp_path: Path, driver: FakeDriver | None = None) -> FastAPI:
    return create_app(
        driver or FakeDriver(), ConfigStore(tmp_path / "config.yaml"), known_devices=lambda: []
    )


def test_create_app_stores_driver(tmp_path: Path) -> None:
    driver = FakeDriver()
    assert make_app(tmp_path, driver).state.driver is driver


def test_create_app_stores_config_store_and_known_devices(tmp_path: Path) -> None:
    store = ConfigStore(tmp_path / "config.yaml")

    def provider() -> list[str]:
        return ["x"]

    app = create_app(FakeDriver(), store, known_devices=provider)
    assert app.state.config_store is store
    assert app.state.known_devices is provider


def test_create_app_serves_health(tmp_path: Path) -> None:
    response = TestClient(make_app(tmp_path)).get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_create_app_exposes_state_store_built_from_driver_and_known_devices(
    tmp_path: Path,
) -> None:
    driver = FakeDriver()
    driver.register("x")
    app = create_app(driver, ConfigStore(tmp_path / "config.yaml"), known_devices=lambda: ["x"])
    with TestClient(app):
        assert app.state.state_store.get("x").online is True


class RecordingLifecycle:
    """Async context manager that records when the lifespan enters and exits it."""

    def __init__(self, events: list[str]) -> None:
        self.events = events

    async def __aenter__(self) -> "RecordingLifecycle":
        self.events.append("enter")
        return self

    async def __aexit__(self, *exc: object) -> None:
        self.events.append("exit")


def test_lifecycle_is_entered_before_the_state_load_and_exited_after_the_reconnector_stops(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    events: list[str] = []
    app = create_app(
        FakeDriver(),
        ConfigStore(tmp_path / "config.yaml"),
        known_devices=lambda: [],
        lifecycle=RecordingLifecycle(events),
    )
    store = app.state.state_store
    real_load = store.load

    async def load() -> None:
        events.append("load")
        await real_load()

    monkeypatch.setattr(store, "load", load)
    with TestClient(app):
        events.append("serving")
        task = app.state.reconnect_task
    assert task.done()
    assert events == ["enter", "load", "serving", "exit"]


def test_lifecycle_is_exited_when_startup_fails_after_entering_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    events: list[str] = []
    app = create_app(
        FakeDriver(),
        ConfigStore(tmp_path / "config.yaml"),
        known_devices=lambda: [],
        lifecycle=RecordingLifecycle(events),
    )

    async def broken_load() -> None:
        raise RuntimeError("boom")

    monkeypatch.setattr(app.state.state_store, "load", broken_load)
    with pytest.raises(RuntimeError, match="boom"), TestClient(app):
        pass
    assert events == ["enter", "exit"]


def test_lifecycle_is_optional(tmp_path: Path) -> None:
    with TestClient(make_app(tmp_path)) as client:
        assert client.get("/api/health").status_code == 200


def never_scan(device_ids: Sequence[str], scan_seconds: float) -> dict[str, Discovered]:
    raise AssertionError("no device is stored, so no scan should run")


def no_client(config: ClientConfig) -> TuyaClient:
    raise AssertionError("no device is stored, so no client should be built")


def test_tinytuya_driver_discovery_runs_only_while_the_app_is_up(tmp_path: Path) -> None:
    repo = DeviceRepository(tmp_path / "smarthouse.db", tmp_path / "master.key")
    driver = TinyTuyaDriver(repo, client_factory=no_client, scanner=never_scan)
    app = create_app(
        driver,
        ConfigStore(tmp_path / "config.yaml"),
        known_devices=repo.known_devices,
        device_repository=repo,
        lifecycle=driver,
    )
    assert not driver.running
    with TestClient(app):
        assert driver.running
    assert not driver.running


def test_empty_database_starts_and_answers_as_documented(tmp_path: Path) -> None:
    data_dir = tmp_path / "data"
    repo = DeviceRepository(data_dir / "smarthouse.db", data_dir / "master.key")
    repo.verify()
    driver = TinyTuyaDriver(repo, client_factory=no_client, scanner=never_scan)
    app = create_app(
        driver,
        ConfigStore(data_dir / "config.yaml"),
        known_devices=repo.known_devices,
        device_repository=repo,
        lifecycle=driver,
    )
    with TestClient(app) as client:
        assert client.get("/api/state").status_code == 404
        assert client.get("/api/config").status_code == 404
        status = client.get("/api/onboarding/status")
        assert status.status_code == 200
        assert status.json() == {"device_count": 0, "has_config": False, "onboarded": False}
    assert not (data_dir / "master.key").exists()
