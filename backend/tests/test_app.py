from fastapi.testclient import TestClient

from smarthouse.drivers.fake import FakeDriver
from smarthouse.main import create_app


def test_create_app_stores_driver() -> None:
    driver = FakeDriver()
    assert create_app(driver).state.driver is driver


def test_create_app_serves_health() -> None:
    response = TestClient(create_app(FakeDriver())).get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
