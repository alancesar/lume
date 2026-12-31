from pathlib import Path

from fastapi.testclient import TestClient

from lume.config import ConfigStore
from lume.drivers.fake import FakeDriver
from lume.main import create_app


def test_health(tmp_path: Path) -> None:
    app = create_app(FakeDriver(), ConfigStore(tmp_path / "config.yaml"), known_devices=lambda: [])
    response = TestClient(app).get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
