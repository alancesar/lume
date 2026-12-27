import asyncio
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from smarthouse.config import ConfigStore
from smarthouse.drivers import Color, LampCommand
from smarthouse.drivers.fake import FakeDriver
from smarthouse.main import create_app

YAML = """\
rooms:
  - id: living
    name: Living
    icon: sofa
    lamps:
      - id: ceiling
        name: Ceiling
        device: dev-b
      - id: floor
        name: Floor
        device: dev-a
  - id: bedroom
    name: Bedroom
    lamps:
      - id: bed
        name: Bed
        device: dev-c
  - id: empty
    name: Empty
"""


@pytest.fixture
def driver() -> FakeDriver:
    fake = FakeDriver()
    for device in ("dev-a", "dev-b", "dev-c", "dev-hidden"):
        fake.register(device)
    return fake


@pytest.fixture
def store(tmp_path: Path) -> ConfigStore:
    return ConfigStore(tmp_path / "config.yaml")


def make_client(driver: FakeDriver, store: ConfigStore, known: list[str]) -> TestClient:
    return TestClient(create_app(driver, store, known_devices=lambda: known))


def lamps_by_id(body: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {lamp["id"]: lamp for r in body["rooms"] for lamp in r["lamps"]}


def test_missing_config_is_404(driver: FakeDriver, store: ConfigStore) -> None:
    with make_client(driver, store, ["dev-a"]) as client:
        response = client.get("/api/state")
    assert response.status_code == 404
    assert response.json() == {"detail": "config not found"}


def test_rooms_and_lamps_keep_yaml_order_and_shape(driver: FakeDriver, store: ConfigStore) -> None:
    store.path.write_text(YAML)
    with make_client(driver, store, ["dev-a", "dev-b", "dev-c"]) as client:
        response = client.get("/api/state")
    assert response.status_code == 200
    body = response.json()
    assert [r["id"] for r in body["rooms"]] == ["living", "bedroom", "empty"]
    assert [lamp["id"] for lamp in body["rooms"][0]["lamps"]] == ["ceiling", "floor"]
    assert body["rooms"][0]["name"] == "Living"
    assert body["rooms"][0]["icon"] == "sofa"
    assert body["rooms"][1]["icon"] is None
    assert body["rooms"][2]["lamps"] == []
    assert body["rooms"][0]["lamps"][0] == {
        "id": "ceiling",
        "name": "Ceiling",
        "online": True,
        "power": False,
        "brightness": 100,
        "color_temp": 50,
        "color": None,
        "mode": "white",
        "supports_color": True,
        "supports_color_temp": True,
        "last_color": None,
    }


def test_off_lamp_exposes_desired_values(driver: FakeDriver, store: ConfigStore) -> None:
    asyncio.run(driver.apply("dev-a", LampCommand(power=True, brightness=25, color_temp=75)))
    asyncio.run(driver.apply("dev-a", LampCommand(power=False)))
    asyncio.run(driver.apply("dev-c", LampCommand(power=True, color=Color(h=120, s=80))))
    store.path.write_text(YAML)
    with make_client(driver, store, ["dev-a", "dev-b", "dev-c"]) as client:
        lamps = lamps_by_id(client.get("/api/state").json())
    assert lamps["floor"]["power"] is False
    assert lamps["floor"]["brightness"] == 25
    assert lamps["floor"]["color_temp"] == 75
    assert lamps["bed"]["mode"] == "color"
    assert lamps["bed"]["color"] == {"h": 120, "s": 80}


def test_lamp_without_color_reports_supports_color_false(
    driver: FakeDriver, store: ConfigStore
) -> None:
    driver.register("dev-c", supports_color=False)
    store.path.write_text(YAML)
    with make_client(driver, store, ["dev-a", "dev-b", "dev-c"]) as client:
        lamps = lamps_by_id(client.get("/api/state").json())
    assert lamps["bed"]["supports_color"] is False
    assert lamps["bed"]["mode"] == "white" and lamps["bed"]["color"] is None
    assert lamps["floor"]["supports_color"] is True


def test_read_lamp_that_goes_offline_keeps_supports_color(
    driver: FakeDriver, store: ConfigStore
) -> None:
    driver.register("dev-c", supports_color=False)
    store.path.write_text(YAML)
    app = create_app(driver, store, known_devices=lambda: ["dev-a", "dev-b", "dev-c"])
    with TestClient(app) as client:
        app.state.state_store.mark_offline("dev-a")
        app.state.state_store.mark_offline("dev-c")
        lamps = lamps_by_id(client.get("/api/state").json())
    assert (lamps["floor"]["online"], lamps["floor"]["supports_color"]) == (False, True)
    assert (lamps["bed"]["online"], lamps["bed"]["supports_color"]) == (False, False)


def test_offline_lamp_is_reported_offline(driver: FakeDriver, store: ConfigStore) -> None:
    driver.set_online("dev-b", False)
    store.path.write_text(YAML)
    with make_client(driver, store, ["dev-a", "dev-b", "dev-c"]) as client:
        lamps = lamps_by_id(client.get("/api/state").json())
    assert lamps["ceiling"]["online"] is False
    assert lamps["floor"]["online"] is True


def test_yaml_lamp_unknown_to_store_is_offline_defaults(
    driver: FakeDriver, store: ConfigStore
) -> None:
    store.path.write_text(YAML)
    with make_client(driver, store, ["dev-a", "dev-c"]) as client:
        response = client.get("/api/state")
    assert response.status_code == 200
    ceiling = lamps_by_id(response.json())["ceiling"]
    assert ceiling == {
        "id": "ceiling",
        "name": "Ceiling",
        "online": False,
        "power": False,
        "brightness": 100,
        "color_temp": 50,
        "color": None,
        "mode": "white",
        "supports_color": False,
        "supports_color_temp": False,
        "last_color": None,
    }


def test_devices_absent_from_yaml_are_hidden(driver: FakeDriver, store: ConfigStore) -> None:
    store.path.write_text(YAML)
    with make_client(driver, store, ["dev-a", "dev-b", "dev-c", "dev-hidden"]) as client:
        body = client.get("/api/state").json()
    assert sorted(lamps_by_id(body)) == ["bed", "ceiling", "floor"]
    assert "dev-hidden" not in str(body)


@pytest.mark.parametrize(
    "text",
    ["rooms: [unclosed", "rooms:\n  - id: Bad Slug\n    name: X\n", "- just\n- a list\n"],
)
def test_invalid_config_is_422_with_config_report(
    driver: FakeDriver, store: ConfigStore, text: str
) -> None:
    store.path.write_text(text)
    with make_client(driver, store, ["dev-a"]) as client:
        response = client.get("/api/state")
    assert response.status_code == 422
    body = response.json()
    assert body["valid"] is False
    assert body["issues"]


def test_non_utf8_config_is_422(driver: FakeDriver, store: ConfigStore) -> None:
    store.path.write_bytes(b"rooms: \xff\xfe\n")
    with make_client(driver, store, ["dev-a"]) as client:
        response = client.get("/api/state")
    assert response.status_code == 422
    assert response.json()["valid"] is False


def test_state_reflects_config_changes_without_restart(
    driver: FakeDriver, store: ConfigStore
) -> None:
    store.path.write_text(YAML)
    with make_client(driver, store, ["dev-a", "dev-b", "dev-c"]) as client:
        assert len(client.get("/api/state").json()["rooms"]) == 3
        store.path.write_text("rooms:\n  - id: only\n    name: Only\n")
        assert [r["id"] for r in client.get("/api/state").json()["rooms"]] == ["only"]


def _lamp(lamp_id: str, device: str) -> str:
    return f"      - id: {lamp_id}\n        name: L\n        device: {device}\n"


def _room(room_id: str, *lamps: str) -> str:
    return f"  - id: {room_id}\n    name: R\n    lamps:\n{''.join(lamps)}"


@pytest.mark.parametrize(
    ("text", "path", "line"),
    [
        (
            "rooms:\n" + _room("a", _lamp("x", "d1")) + _room("b", _lamp("x", "d2")),
            ["rooms", 1, "lamps", 0, "id"],
            11,
        ),
        (
            "rooms:\n" + _room("a", _lamp("x", "d1")) + _room("a", _lamp("y", "d2")),
            ["rooms", 1, "id"],
            8,
        ),
        (
            "rooms:\n" + _room("a", _lamp("x", "d1")) + _room("b", _lamp("y", "d1")),
            ["rooms", 1, "lamps", 0, "device"],
            13,
        ),
        (
            "rooms:\n" + _room("a", _lamp("x", "d1"), _lamp("y", "d1")),
            ["rooms", 0, "lamps", 1, "device"],
            10,
        ),
    ],
)
def test_consistency_errors_are_422(
    driver: FakeDriver, store: ConfigStore, text: str, path: list[str | int], line: int
) -> None:
    store.path.write_text(text)
    with make_client(driver, store, []) as client:
        response = client.get("/api/state")
    assert response.status_code == 422
    body = response.json()
    assert body["valid"] is False
    assert [i["path"] for i in body["issues"]] == [path]
    assert body["issues"][0]["line"] == line
    assert not any("unknown device" in i["message"] for i in body["issues"])


def test_off_lamp_in_color_mode_keeps_its_color(driver: FakeDriver, store: ConfigStore) -> None:
    asyncio.run(driver.apply("dev-c", LampCommand(power=True, color=Color(h=200, s=40))))
    asyncio.run(driver.apply("dev-c", LampCommand(power=False)))
    store.path.write_text(YAML)
    with make_client(driver, store, ["dev-a", "dev-b", "dev-c"]) as client:
        bed = lamps_by_id(client.get("/api/state").json())["bed"]
    assert bed["power"] is False
    assert bed["mode"] == "color"
    assert bed["color"] == {"h": 200, "s": 40}


def test_missing_state_store_is_503(driver: FakeDriver, store: ConfigStore) -> None:
    store.path.write_text(YAML)
    app = create_app(driver, store, known_devices=lambda: ["dev-a"])
    del app.state.state_store
    with TestClient(app) as client:
        response = client.get("/api/state")
    assert response.status_code == 503
    assert response.json() == {"detail": "state store unavailable"}
