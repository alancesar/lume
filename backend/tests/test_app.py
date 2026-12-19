from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from smarthouse.config import ConfigStore
from smarthouse.drivers.fake import FakeDriver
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
