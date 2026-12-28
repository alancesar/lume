"""POST /api/groups/{id}/command (PRD 02, sections 5 and 6; ADR-14)."""

import asyncio
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from smarthouse.config import ConfigStore
from smarthouse.drivers import LampCommand, LampState
from smarthouse.drivers.fake import FakeDriver
from smarthouse.main import create_app
from smarthouse.state import StateStore

# The group lists its lamps in another order than the room, and "alone" is in no group.
YAML = """\
rooms:
  - id: living
    name: Living
    lamps:
      - {id: one, name: One, device: dev-a}
      - {id: two, name: Two, device: dev-b}
      - {id: three, name: Three, device: dev-c}
      - {id: alone, name: Alone, device: dev-d}
    groups:
      - {id: ceiling, name: Ceiling, lamps: [three, one, two]}
"""
GROUP = {"id": "ceiling", "name": "Ceiling", "lamps": ["three", "one", "two"]}
GROUP_DEVICES = ("dev-a", "dev-b", "dev-c")
RED = {"h": 0, "s": 100}


@pytest.fixture
def driver() -> FakeDriver:
    fake = FakeDriver()
    for device in (*GROUP_DEVICES, "dev-d"):
        fake.register(device)
    return fake


@pytest.fixture
def store(tmp_path: Path) -> ConfigStore:
    s = ConfigStore(tmp_path / "config.yaml")
    s.path.write_text(YAML)
    return s


@pytest.fixture
def client(driver: FakeDriver, store: ConfigStore) -> Any:
    with TestClient(create_app(driver, store, known_devices=driver.device_ids)) as c:
        yield c


def post(client: TestClient, body: Any, group: str = "ceiling") -> Any:
    return client.post(f"/api/groups/{group}/command", json=body)


def lamps(client: TestClient) -> dict[str, dict[str, Any]]:
    rooms = client.get("/api/state").json()["rooms"]
    return {lamp["id"]: lamp for room in rooms for lamp in room["lamps"]}


def turn_on(client: TestClient, driver: FakeDriver, *lamp_ids: str) -> None:
    for lamp_id in lamp_ids:
        assert client.post(f"/api/lamps/{lamp_id}/command", json={"power": True}).is_success
    driver.sent.clear()


def take_offline(client: TestClient, driver: FakeDriver, device: str) -> None:
    driver.set_online(device, False)
    state_store: StateStore = client.app.state.state_store  # type: ignore[attr-defined]
    state_store.mark_offline(device)


def test_power_on_and_off_every_lamp_of_the_group_only(
    client: TestClient, driver: FakeDriver
) -> None:
    for power in (True, False):
        response = post(client, {"power": power})
        assert response.status_code == 200
        state = lamps(client)
        assert response.json() == {
            "group": GROUP,
            "lamps": [state["three"], state["one"], state["two"]],
            "skipped_offline": [],
            "failed": [],
        }
        assert [state[i]["power"] for i in GROUP["lamps"]] == [power] * 3
        assert state["alone"]["power"] is False
    assert {device for device, _ in driver.sent} == set(GROUP_DEVICES)


@pytest.mark.parametrize(
    "body",
    [{"brightness": 25}, {"color_temp": 75}, {"color": RED}, {"brightness": 25, "color": RED}],
)
def test_adjusting_reaches_the_lit_lamps_and_only_stores_in_the_others(
    client: TestClient, driver: FakeDriver, body: dict[str, Any]
) -> None:
    turn_on(client, driver, "one")
    response = post(client, body)
    assert response.status_code == 200
    assert driver.sent == [("dev-a", body)]
    for lamp in response.json()["lamps"]:
        assert lamp["power"] is (lamp["id"] == "one")
        assert {key: lamp[key] for key in body} == body


def test_brightness_zero_turns_all_off_and_keeps_the_step(
    client: TestClient, driver: FakeDriver
) -> None:
    turn_on(client, driver, "one", "two")
    response = post(client, {"brightness": 0})
    assert response.status_code == 200
    assert {(lamp["power"], lamp["brightness"]) for lamp in response.json()["lamps"]} == {
        (False, 100)
    }
    assert sorted(driver.sent) == [("dev-a", {"power": False}), ("dev-b", {"power": False})]


def test_offline_lamp_is_skipped_and_untouched(client: TestClient, driver: FakeDriver) -> None:
    take_offline(client, driver, "dev-b")
    before = lamps(client)["two"]
    response = post(client, {"power": True, "brightness": 50})
    assert response.status_code == 200
    body = response.json()
    assert (body["skipped_offline"], body["failed"]) == (["two"], [])
    assert lamps(client)["two"] == before
    assert {device for device, _ in driver.sent} == {"dev-a", "dev-c"}


def test_partial_failure_keeps_the_lamps_that_changed(
    client: TestClient, driver: FakeDriver
) -> None:
    driver.fail_next("dev-c")  # the first of the group
    driver.set_online("dev-b", False)  # the store still says online
    response = post(client, {"power": True})
    assert response.status_code == 200
    body = response.json()
    assert (body["skipped_offline"], body["failed"]) == (["two"], ["three"])
    assert [(lamp["id"], lamp["online"], lamp["power"]) for lamp in body["lamps"]] == [
        ("three", True, False),
        ("one", True, True),
        ("two", False, False),
    ]


def test_unexpected_exception_in_one_lamp_is_reported_as_failed(
    client: TestClient, driver: FakeDriver, monkeypatch: pytest.MonkeyPatch
) -> None:
    real_apply = driver.apply

    async def apply(device_id: str, command: LampCommand) -> LampState:
        if device_id == "dev-a":
            raise RuntimeError("boom")
        return await real_apply(device_id, command)

    monkeypatch.setattr(driver, "apply", apply)
    response = post(client, {"power": True})
    assert response.status_code == 200
    assert response.json()["failed"] == ["one"]


def test_no_online_lamp_is_409_and_sends_nothing(client: TestClient, driver: FakeDriver) -> None:
    for device in GROUP_DEVICES:
        take_offline(client, driver, device)
    response = post(client, {"color": RED})
    assert response.status_code == 409
    assert response.json() == {"detail": "group has no online lamps"}
    assert driver.sent == []


def test_every_attempted_lamp_going_offline_is_409(client: TestClient, driver: FakeDriver) -> None:
    for device in GROUP_DEVICES:
        driver.set_online(device, False)
    response = post(client, {"power": True})
    assert response.status_code == 409
    assert response.json() == {"detail": "group offline"}
    assert not any(lamps(client)[i]["online"] for i in GROUP["lamps"])


def test_no_success_and_one_failure_is_502(client: TestClient, driver: FakeDriver) -> None:
    driver.fail_next("dev-a")
    driver.set_online("dev-b", False)
    driver.set_online("dev-c", False)
    response = post(client, {"power": True})
    assert response.status_code == 502
    assert response.json() == {"detail": "group command failed"}


@pytest.mark.parametrize("lit", [True, False])
def test_color_with_an_online_lamp_without_color_is_422_and_changes_nothing(
    driver: FakeDriver, store: ConfigStore, lit: bool
) -> None:
    driver.register("dev-b", supports_color=False)
    with TestClient(create_app(driver, store, known_devices=driver.device_ids)) as client:
        if lit:
            turn_on(client, driver, "one", "two", "three")
        before = lamps(client)
        response = post(client, {"color": RED, "brightness": 25})
        assert response.status_code == 422
        report = response.json()
        assert report["valid"] is False and report["unassigned"] == []
        assert [(i["path"], i["line"], i["column"]) for i in report["issues"]] == [
            (["color"], None, None)
        ]
        assert driver.sent == []
        assert lamps(client) == before
        assert post(client, {"color_temp": 25}).status_code == 200  # white still works


@pytest.mark.parametrize("lit", [True, False])
def test_color_temp_with_an_online_brightness_only_lamp_is_422_and_changes_nothing(
    driver: FakeDriver, store: ConfigStore, lit: bool
) -> None:
    driver.register("dev-b", supports_color=False, supports_color_temp=False)
    with TestClient(create_app(driver, store, known_devices=driver.device_ids)) as client:
        if lit:
            turn_on(client, driver, "one", "two", "three")
        before = lamps(client)
        response = post(client, {"color_temp": 25, "brightness": 25})
        assert response.status_code == 422
        assert [(i["path"], i["message"]) for i in response.json()["issues"]] == [
            (["color_temp"], "these lamps do not support color temperature: two")
        ]
        assert driver.sent == []
        assert lamps(client) == before
        assert post(client, {"brightness": 25}).status_code == 200


def test_offline_brightness_only_lamp_does_not_block_color_temp(
    driver: FakeDriver, store: ConfigStore
) -> None:
    driver.register("dev-b", supports_color=False, supports_color_temp=False)
    with TestClient(create_app(driver, store, known_devices=driver.device_ids)) as client:
        take_offline(client, driver, "dev-b")
        response = post(client, {"color_temp": 25})
        assert response.status_code == 200
        assert response.json()["skipped_offline"] == ["two"]


def test_offline_lamp_without_color_does_not_block_color(
    driver: FakeDriver, store: ConfigStore
) -> None:
    driver.register("dev-b", supports_color=False)
    with TestClient(create_app(driver, store, known_devices=driver.device_ids)) as client:
        take_offline(client, driver, "dev-b")
        response = post(client, {"color": RED})
        assert response.status_code == 200
        assert response.json()["skipped_offline"] == ["two"]
        assert lamps(client)["one"]["last_color"] == RED


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"power": "true"},
        {"brightness": 30},
        {"color_temp": 10},
        {"power": True, "brightness": 0},
        {"color": RED, "color_temp": 50},
        {"color": {"h": 0}},
        {"power": True, "extra": 1},
        [True],
    ],
)
def test_invalid_body_answers_like_the_lamp_route(
    client: TestClient, driver: FakeDriver, body: Any
) -> None:
    response = post(client, body)
    assert response.status_code == 422
    assert response.json() == client.post("/api/lamps/one/command", json=body).json()
    assert response.json()["issues"]
    assert driver.sent == []


@pytest.mark.parametrize("group", ["nope", "living", "one"])  # room and lamp ids do not count
def test_unknown_group_is_404(client: TestClient, group: str) -> None:
    response = post(client, {"power": True}, group=group)
    assert response.status_code == 404
    assert response.json() == {"detail": "group not found"}


def test_missing_config_is_404(client: TestClient, store: ConfigStore) -> None:
    store.path.unlink()
    response = post(client, {"power": True})
    assert response.status_code == 404
    assert response.json() == {"detail": "config not found"}


def test_invalid_stored_config_is_the_state_report(client: TestClient, store: ConfigStore) -> None:
    store.path.write_text(YAML.replace("[three, one, two]", "[three, nope]"))
    response = post(client, {"power": True})
    assert response.status_code == 422
    assert response.json() == client.get("/api/state").json()
    assert response.json()["issues"][0]["path"] == ["rooms", 0, "groups", 0, "lamps", 1]


def test_missing_state_store_is_503(driver: FakeDriver, store: ConfigStore) -> None:
    app = create_app(driver, store, known_devices=driver.device_ids)
    del app.state.state_store
    with TestClient(app) as c:
        assert post(c, {"power": True}).status_code == 503


def test_lamps_are_commanded_concurrently(
    client: TestClient, driver: FakeDriver, monkeypatch: pytest.MonkeyPatch
) -> None:
    real_apply = driver.apply
    started: list[str] = []
    all_started = asyncio.Event()

    async def apply(device_id: str, command: LampCommand) -> LampState:
        started.append(device_id)
        if len(started) == 3:
            all_started.set()
        # sequential calls would never reach 3 started before the first returns
        await asyncio.wait_for(all_started.wait(), timeout=2)
        return await real_apply(device_id, command)

    monkeypatch.setattr(driver, "apply", apply)
    response = post(client, {"power": True})
    assert response.status_code == 200
    assert response.json()["failed"] == []
    assert sorted(started) == list(GROUP_DEVICES)
