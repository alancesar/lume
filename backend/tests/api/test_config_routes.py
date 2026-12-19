from collections.abc import Callable
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from smarthouse.config import ConfigStore
from smarthouse.drivers.fake import FakeDriver
from smarthouse.main import create_app

KNOWN = ["dev-a", "dev-b", "dev-c"]

VALID = """\
# my house
rooms:
  - id: living
    name: Living
    lamps:
      - id: ceiling
        name: Ceiling
        device: dev-b  # keep me
"""


@pytest.fixture
def known() -> list[str]:
    return list(KNOWN)


@pytest.fixture
def store(tmp_path: Path) -> ConfigStore:
    return ConfigStore(tmp_path / "config.yaml")


@pytest.fixture
def client(store: ConfigStore, known: list[str]) -> TestClient:
    return TestClient(create_app(FakeDriver(), store, known_devices=lambda: known))


def room(lamps: str, room_id: str = "living") -> str:
    return f"  - id: {room_id}\n    name: R\n    lamps:\n{lamps}"


def lamp(lamp_id: str, device: str) -> str:
    return f"      - id: {lamp_id}\n        name: L\n        device: {device}\n"


def test_get_missing_is_404(client: TestClient) -> None:
    response = client.get("/api/config")
    assert response.status_code == 404
    assert response.json() == {"detail": "config not found"}


def test_get_returns_exact_text_after_put(client: TestClient, store: ConfigStore) -> None:
    assert client.put("/api/config", json={"text": VALID}).status_code == 200
    response = client.get("/api/config")
    assert response.status_code == 200
    assert response.json() == {"text": VALID}
    assert store.path.read_bytes() == VALID.encode()


def test_get_non_utf8_is_422_with_issue(client: TestClient, store: ConfigStore) -> None:
    store.path.write_bytes(b"rooms: []\n\xff\n")
    response = client.get("/api/config")
    assert response.status_code == 422
    body = response.json()
    assert body["valid"] is False
    assert body["unassigned"] == []
    assert len(body["issues"]) == 1
    assert (body["issues"][0]["line"], body["issues"][0]["column"]) == (2, 1)


def test_validate_valid_lists_unassigned_in_order(client: TestClient, known: list[str]) -> None:
    known[:] = ["dev-c", "dev-b", "dev-a"]
    response = client.post("/api/config/validate", json={"text": VALID})
    assert response.status_code == 200
    assert response.json() == {"valid": True, "issues": [], "unassigned": ["dev-c", "dev-a"]}


def test_validate_unknown_device_has_line_and_column(client: TestClient) -> None:
    text = "rooms:\n" + room(lamp("a", "nope"))
    body = client.post("/api/config/validate", json={"text": text}).json()
    assert body["valid"] is False
    [issue] = body["issues"]
    assert issue["path"] == ["rooms", 0, "lamps", 0, "device"]
    assert "unknown device" in issue["message"]
    assert (issue["line"], issue["column"]) == (7, 17)


def test_validate_duplicate_device_adr10(client: TestClient) -> None:
    text = "rooms:\n" + room(lamp("a", "dev-a") + lamp("b", "dev-a"))
    body = client.post("/api/config/validate", json={"text": text}).json()
    assert body["valid"] is False
    assert any("already assigned" in i["message"] for i in body["issues"])


def test_validate_duplicate_ids(client: TestClient) -> None:
    text = "rooms:\n" + room(lamp("a", "dev-a") + lamp("a", "dev-b")) + room(lamp("c", "dev-c"))
    messages = [
        i["message"]
        for i in client.post("/api/config/validate", json={"text": text}).json()["issues"]
    ]
    assert any("duplicate lamp id" in m for m in messages)
    assert any("duplicate room id" in m for m in messages)


def test_validate_yaml_syntax_error(client: TestClient) -> None:
    response = client.post("/api/config/validate", json={"text": "rooms: [\n  - a\n"})
    assert response.status_code == 200
    body = response.json()
    assert body["valid"] is False
    [issue] = body["issues"]
    assert issue["line"] is not None and issue["column"] is not None


def test_validate_duplicate_yaml_keys(client: TestClient) -> None:
    body = client.post("/api/config/validate", json={"text": "rooms: []\nrooms: []\n"}).json()
    assert body["valid"] is False
    assert body["issues"]


def test_validate_whitespace_only_text(client: TestClient) -> None:
    body = client.post("/api/config/validate", json={"text": "  \n\n"}).json()
    assert body["valid"] is False
    assert body["issues"]


def test_validate_empty_text(client: TestClient) -> None:
    response = client.post("/api/config/validate", json={"text": ""})
    assert response.status_code == 200
    assert response.json()["valid"] is False


def test_validate_never_writes(client: TestClient, store: ConfigStore) -> None:
    client.post("/api/config/validate", json={"text": VALID})
    assert not store.path.exists()


def test_put_valid_writes_and_backs_up_on_second_put(
    client: TestClient, store: ConfigStore
) -> None:
    first = client.put("/api/config", json={"text": VALID})
    assert first.status_code == 200
    assert first.json() == {"valid": True, "issues": [], "unassigned": ["dev-a", "dev-c"]}
    assert not store.backup_path.exists()
    second_text = VALID.replace("Living", "Lounge")
    assert client.put("/api/config", json={"text": second_text}).status_code == 200
    assert store.path.read_text() == second_text
    assert store.backup_path.read_text() == VALID


def test_put_invalid_is_422_in_validate_shape_and_writes_nothing(
    client: TestClient, store: ConfigStore
) -> None:
    client.put("/api/config", json={"text": VALID})
    client.put("/api/config", json={"text": VALID.replace("Living", "Lounge")})
    before = (store.path.read_bytes(), store.backup_path.read_bytes())
    bad = "rooms:\n" + room(lamp("a", "nope"))
    response = client.put("/api/config", json={"text": bad})
    assert response.status_code == 422
    body = response.json()
    assert body["valid"] is False
    assert body["issues"][0]["line"] == 7
    assert "detail" not in body
    assert (store.path.read_bytes(), store.backup_path.read_bytes()) == before


def test_put_invalid_creates_no_file(client: TestClient, store: ConfigStore) -> None:
    assert client.put("/api/config", json={"text": "rooms: ["}).status_code == 422
    assert not store.path.exists()


def test_oversize_text_is_rejected(client: TestClient, store: ConfigStore) -> None:
    text = "#" * (256 * 1024 + 1)
    assert client.post("/api/config/validate", json={"text": text}).status_code == 422
    assert client.put("/api/config", json={"text": text}).status_code == 422
    assert not store.path.exists()


def test_known_devices_is_called_per_request(store: ConfigStore, known: list[str]) -> None:
    provider: Callable[[], list[str]] = lambda: known  # noqa: E731
    client = TestClient(create_app(FakeDriver(), store, known_devices=provider))
    assert client.post("/api/config/validate", json={"text": VALID}).json()["valid"] is True
    known.remove("dev-b")
    assert client.post("/api/config/validate", json={"text": VALID}).json()["valid"] is False
