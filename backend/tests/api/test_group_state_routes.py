"""`groups` and `last_color` in the state shapes (PRD 02, sections 5 and 6)."""

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from smarthouse.config import ConfigStore
from smarthouse.drivers.fake import FakeDriver
from smarthouse.main import create_app

YAML = """\
rooms:
  - id: living
    name: Living
    lamps:
      - {id: one, name: One, device: dev-a}
      - {id: two, name: Two, device: dev-b}
      - {id: alone, name: Alone, device: dev-c}
    groups:
      - {id: ceiling, name: Ceiling, lamps: [two, one]}
  - id: other
    name: Other
"""
GROUP = {"id": "ceiling", "name": "Ceiling", "lamps": ["two", "one"]}


@pytest.fixture
def client(tmp_path: Path) -> Any:
    driver = FakeDriver()
    for device in ("dev-a", "dev-b", "dev-c"):
        driver.register(device)
    store = ConfigStore(tmp_path / "config.yaml")
    store.path.write_text(YAML)
    with TestClient(create_app(driver, store, known_devices=driver.device_ids)) as c:
        yield c


def lamp(client: TestClient, lamp_id: str = "one") -> dict[str, Any]:
    lamps = client.get("/api/state").json()["rooms"][0]["lamps"]
    found: dict[str, Any] = next(item for item in lamps if item["id"] == lamp_id)
    return found


def command(client: TestClient, body: dict[str, Any]) -> dict[str, Any]:
    response = client.post("/api/lamps/one/command", json=body)
    assert response.status_code == 200
    result: dict[str, Any] = response.json()
    return result


def test_state_lists_groups_and_keeps_every_lamp_in_the_room(client: TestClient) -> None:
    living, other = client.get("/api/state").json()["rooms"]
    assert living["groups"] == [GROUP]
    assert [item["id"] for item in living["lamps"]] == ["one", "two", "alone"]
    assert other["groups"] == []


def test_room_command_answers_with_the_groups_too(client: TestClient) -> None:
    room = client.post("/api/rooms/living/command", json={"power": True}).json()["room"]
    assert room["groups"] == [GROUP]
    assert room == client.get("/api/state").json()["rooms"][0]


@pytest.mark.parametrize("power", [True, False])  # an off lamp only stores the values
def test_last_color_survives_going_to_white_and_back(client: TestClient, power: bool) -> None:
    assert lamp(client)["last_color"] is None
    red = {"h": 0, "s": 100}
    blue = {"h": 240, "s": 80}
    if power:
        command(client, {"power": True})
    out = command(client, {"color": red})
    assert (out["color"], out["last_color"]) == (red, red)
    out = command(client, {"color_temp": 25})
    assert (out["mode"], out["color"], out["last_color"]) == ("white", None, red)
    assert lamp(client) == out
    out = command(client, {"color": blue})
    assert (out["mode"], out["color"], out["last_color"]) == ("color", blue, blue)
