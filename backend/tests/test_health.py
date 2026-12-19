from fastapi.testclient import TestClient

from smarthouse.drivers.fake import FakeDriver
from smarthouse.main import create_app


def test_health() -> None:
    response = TestClient(create_app(FakeDriver())).get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
