import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from httpx2 import Response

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
    [issue] = body["issues"]
    assert issue["path"] == ["rooms"]
    assert issue["message"] == "duplicate key 'rooms' (first at line 1)"
    assert (issue["line"], issue["column"]) == (2, 1)


@pytest.mark.parametrize("text", ["  \n\n", ""])
def test_validate_blank_text(client: TestClient, text: str) -> None:
    response = client.post("/api/config/validate", json={"text": text})
    assert response.status_code == 200
    body = response.json()
    assert body["valid"] is False
    [issue] = body["issues"]
    assert issue["path"] == []
    assert issue["message"] == "document must be a mapping with 'rooms'"
    assert (issue["line"], issue["column"]) == (None, None)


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


CAP = 64 * 1024
MARKER = "SECRET-MARKER-XYZ"
JSON_HEADERS = {"content-type": "application/json"}


def assert_report_error(
    response: Response, status: int, message: str | None = None
) -> dict[str, Any]:
    assert response.status_code == status
    body = response.json()
    assert body["valid"] is False
    assert body["unassigned"] == []
    assert "detail" not in body
    [issue] = body["issues"]
    assert (issue["line"], issue["column"]) == (None, None)
    if message is not None:
        assert issue["message"] == message
    assert len(response.content) < 1024
    assert MARKER not in response.text
    result: dict[str, Any] = body
    return result


def padded_body(size: int) -> bytes:
    """A valid JSON body of exactly `size` bytes (ASCII), padded by a trailing comment."""

    def build(pad: int) -> bytes:
        text = VALID + "#" + "x" * pad
        return json.dumps({"text": text}, separators=(",", ":")).encode()

    return build(size - len(build(0)))


BAD_BODY = "request body must be JSON with a 'text' string"


@pytest.mark.parametrize("method", ["post", "put"])
@pytest.mark.parametrize(
    ("content", "path"),
    [
        (json.dumps({"other": MARKER}), ["text"]),
        (json.dumps({"text": {"x": MARKER}}), ["text"]),
        (json.dumps([MARKER]), []),
    ],
)
def test_bad_request_body_uses_report_shape(
    client: TestClient, method: str, content: str, path: list[str | int]
) -> None:
    url = "/api/config/validate" if method == "post" else "/api/config"
    response = client.request(method.upper(), url, content=content, headers=JSON_HEADERS)
    body = assert_report_error(response, 422, BAD_BODY)
    assert body["issues"][0]["path"] == path


def test_malformed_json_uses_report_shape(client: TestClient) -> None:
    response = client.post(
        "/api/config/validate", content='{"text": "' + MARKER, headers=JSON_HEADERS
    )
    body = assert_report_error(response, 422, BAD_BODY)
    assert body["issues"][0]["path"] == []


@pytest.fixture
def rooted_client(store: ConfigStore, known: list[str]) -> TestClient:
    app = create_app(FakeDriver(), store, known_devices=lambda: known)
    return TestClient(app, root_path="/x")


@pytest.mark.parametrize("path", ["/x/api/config", "/x/api/config/validate"])
def test_protections_apply_under_root_path(
    rooted_client: TestClient, store: ConfigStore, path: str
) -> None:
    method = "PUT" if path.endswith("config") else "POST"
    big = rooted_client.request(method, path, content=padded_body(CAP + 1), headers=JSON_HEADERS)
    assert_report_error(big, 413, "request body too large (max 64 KiB)")
    bad = rooted_client.request(
        method, path, content=json.dumps({"other": MARKER}), headers=JSON_HEADERS
    )
    assert_report_error(bad, 422, BAD_BODY)
    assert not store.path.exists()


def test_cap_ignores_non_config_paths_under_root_path(rooted_client: TestClient) -> None:
    async def other(request: Request) -> dict[str, int]:
        return {"size": len(await request.body())}

    cast(FastAPI, rooted_client.app).add_api_route("/api/other", other, methods=["POST"])
    big = b"x" * (CAP + 10)
    assert rooted_client.post("/x/api/other", content=big).json() == {"size": CAP + 10}


def test_other_paths_keep_default_validation_errors(client: TestClient) -> None:
    def probe(n: int) -> int:
        return n

    cast(FastAPI, client.app).add_api_route("/probe", probe)

    response = client.get("/probe?n=x")
    assert response.status_code == 422
    assert "detail" in response.json()


def test_other_api_paths_use_the_report_shape(client: TestClient) -> None:
    def probe(n: int) -> int:
        return n

    cast(FastAPI, client.app).add_api_route("/api/probe", probe)

    response = client.get("/api/probe?n=x")
    assert response.status_code == 422
    body = response.json()
    assert body["valid"] is False and body["unassigned"] == []
    assert body["issues"][0]["path"] == ["n"]
    assert body["issues"][0]["line"] is None


def test_body_of_exactly_the_cap_is_accepted(client: TestClient, store: ConfigStore) -> None:
    body = padded_body(CAP)
    assert len(body) == CAP
    response = client.post("/api/config/validate", content=body, headers=JSON_HEADERS)
    assert response.status_code == 200
    assert response.json()["valid"] is True
    assert client.put("/api/config", content=body, headers=JSON_HEADERS).status_code == 200


@pytest.mark.parametrize("method", ["post", "put"])
def test_one_byte_over_the_cap_is_413(client: TestClient, store: ConfigStore, method: str) -> None:
    url = "/api/config/validate" if method == "post" else "/api/config"
    response = client.request(
        method.upper(), url, content=padded_body(CAP + 1), headers=JSON_HEADERS
    )
    assert_report_error(response, 413, "request body too large (max 64 KiB)")
    assert not store.path.exists()


def test_huge_extra_field_next_to_text_is_413(client: TestClient) -> None:
    body = json.dumps({"text": VALID, "extra": MARKER + "y" * (20 * 1024 * 1024)})
    response = client.post("/api/config/validate", content=body, headers=JSON_HEADERS)
    assert_report_error(response, 413)


def test_multibyte_text_over_the_cap_in_bytes_is_413(client: TestClient) -> None:
    body = json.dumps({"text": "é" * 200_000}, ensure_ascii=False).encode()
    assert len(body) > CAP
    response = client.post("/api/config/validate", content=body, headers=JSON_HEADERS)
    assert_report_error(response, 413)


def test_chunked_body_without_content_length_over_the_cap_is_413(
    client: TestClient, store: ConfigStore
) -> None:
    body = padded_body(CAP + 1)

    def chunks() -> Iterator[bytes]:
        for i in range(0, len(body), 16 * 1024):
            yield body[i : i + 16 * 1024]

    response = client.put("/api/config", content=chunks(), headers=JSON_HEADERS)
    assert "content-length" not in response.request.headers
    assert_report_error(response, 413)
    assert not store.path.exists()


def test_chunked_body_within_the_cap_is_accepted(client: TestClient) -> None:
    body = padded_body(CAP)

    def chunks() -> Iterator[bytes]:
        for i in range(0, len(body), 16 * 1024):
            yield body[i : i + 16 * 1024]

    response = client.post("/api/config/validate", content=chunks(), headers=JSON_HEADERS)
    assert response.status_code == 200


def test_cap_applies_only_to_config_paths(client: TestClient) -> None:
    async def other(request: Request) -> dict[str, int]:
        return {"size": len(await request.body())}

    cast(FastAPI, client.app).add_api_route("/api/other", other, methods=["POST"])

    big = b"x" * (CAP + 10)
    assert client.post("/api/other", content=big).json() == {"size": CAP + 10}


def test_get_config_is_documented_in_openapi(client: TestClient) -> None:
    operation = client.get("/openapi.json").json()["paths"]["/api/config"]["get"]
    assert {"200", "404", "422"} <= set(operation["responses"])


def test_known_devices_is_called_per_request(store: ConfigStore, known: list[str]) -> None:
    def provider() -> list[str]:
        return known

    client = TestClient(create_app(FakeDriver(), store, known_devices=provider))
    assert client.post("/api/config/validate", json={"text": VALID}).json()["valid"] is True
    known.remove("dev-b")
    assert client.post("/api/config/validate", json={"text": VALID}).json()["valid"] is False
