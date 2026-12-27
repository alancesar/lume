import asyncio
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from smarthouse.config import ConfigStore
from smarthouse.drivers import LampCommand, LampState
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
        device: dev-a
      - id: floor
        name: Floor
        device: dev-b
      - id: shelf
        name: Shelf
        device: dev-c
  - id: empty
    name: Empty
    lamps: []
  - id: other
    name: Other
    lamps:
      - id: desk
        name: Desk
        device: dev-d
"""

DEVICES = ("dev-a", "dev-b", "dev-c", "dev-d")
ROOM_KEYS = {"id", "name", "icon", "lamps", "groups"}


@pytest.fixture
def driver() -> FakeDriver:
    fake = FakeDriver()
    for device in DEVICES:
        fake.register(device)
    return fake


@pytest.fixture
def store(tmp_path: Path) -> ConfigStore:
    s = ConfigStore(tmp_path / "config.yaml")
    s.path.write_text(YAML)
    return s


@pytest.fixture
def client(driver: FakeDriver, store: ConfigStore) -> Any:
    app = create_app(driver, store, known_devices=lambda: driver.device_ids())
    with TestClient(app) as c:
        yield c


def post(client: TestClient, body: Any, room: str = "living") -> Any:
    return client.post(f"/api/rooms/{room}/command", json=body)


def state_room(client: TestClient, room: str = "living") -> dict[str, Any]:
    rooms = client.get("/api/state").json()["rooms"]
    found: dict[str, Any] = {r["id"]: r for r in rooms}[room]
    return found


def powers(client: TestClient) -> dict[str, bool]:
    return {lamp["id"]: lamp["power"] for lamp in state_room(client)["lamps"]}


def test_turn_all_on_then_off_response_is_state_room(client: TestClient) -> None:
    response = post(client, {"power": True})
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"room", "skipped_offline", "failed"}
    assert body["skipped_offline"] == [] and body["failed"] == []
    assert body["room"] == state_room(client)
    assert set(body["room"]) == ROOM_KEYS
    assert powers(client) == {"ceiling": True, "floor": True, "shelf": True}
    response = post(client, {"power": False})
    assert response.status_code == 200
    assert response.json()["room"] == state_room(client)
    assert powers(client) == {"ceiling": False, "floor": False, "shelf": False}


def test_room_lamps_carry_supports_color(driver: FakeDriver, store: ConfigStore) -> None:
    driver.register("dev-b", supports_color=False)
    app = create_app(driver, store, known_devices=lambda: driver.device_ids())
    with TestClient(app) as client:
        body = post(client, {"power": True}).json()
    flags = {lamp["id"]: lamp["supports_color"] for lamp in body["room"]["lamps"]}
    assert flags == {"ceiling": True, "floor": False, "shelf": True}


def test_mixed_lamps_follow_the_given_power(client: TestClient) -> None:
    client.post("/api/lamps/floor/command", json={"power": True})
    assert powers(client) == {"ceiling": False, "floor": True, "shelf": False}
    assert post(client, {"power": False}).status_code == 200
    assert set(powers(client).values()) == {False}
    client.post("/api/lamps/floor/command", json={"power": True})
    assert post(client, {"power": True}).status_code == 200
    assert set(powers(client).values()) == {True}


def test_only_the_room_lamps_are_commanded(client: TestClient, driver: FakeDriver) -> None:
    post(client, {"power": True})
    assert {dev for dev, _ in driver.sent} == {"dev-a", "dev-b", "dev-c"}
    assert state_room(client, "other")["lamps"][0]["power"] is False


def test_offline_lamps_are_skipped_reported_and_untouched(
    client: TestClient, driver: FakeDriver
) -> None:
    post(client, {"power": True})
    driver.sent.clear()
    driver.set_online("dev-b", False)
    client.app.state.state_store.mark_offline("dev-b")  # type: ignore[attr-defined]
    response = post(client, {"power": False})
    assert response.status_code == 200
    body = response.json()
    assert body["skipped_offline"] == ["floor"]
    assert body["failed"] == []
    assert all(dev != "dev-b" for dev, _ in driver.sent)
    lamps = {lamp["id"]: lamp for lamp in body["room"]["lamps"]}
    assert (lamps["floor"]["online"], lamps["floor"]["power"]) == (False, True)
    assert lamps["ceiling"]["power"] is False and lamps["shelf"]["power"] is False
    assert body["room"] == state_room(client)


def test_all_offline_is_409_and_sends_nothing(client: TestClient, driver: FakeDriver) -> None:
    for device in ("dev-a", "dev-b", "dev-c"):
        client.app.state.state_store.mark_offline(device)  # type: ignore[attr-defined]
    response = post(client, {"power": True})
    assert response.status_code == 409
    assert response.json() == {"detail": "room has no online lamps"}
    assert driver.sent == []


def test_empty_room_is_409_and_sends_nothing(client: TestClient, driver: FakeDriver) -> None:
    response = post(client, {"power": True}, room="empty")
    assert response.status_code == 409
    assert response.json() == {"detail": "room has no lamps"}
    assert driver.sent == []


def test_unknown_room_is_404(client: TestClient, driver: FakeDriver) -> None:
    response = post(client, {"power": True}, room="nope")
    assert response.status_code == 404
    assert response.json() == {"detail": "room not found"}
    assert post(client, {"power": True}, room="ceiling").status_code == 404  # lamp id
    assert driver.sent == []


def test_partial_failure_is_200_with_failed_and_others_applied(
    client: TestClient, driver: FakeDriver
) -> None:
    driver.fail_next("dev-b")
    response = post(client, {"power": True})
    assert response.status_code == 200
    body = response.json()
    assert body["failed"] == ["floor"]
    assert body["skipped_offline"] == []
    assert {lamp["id"]: lamp["power"] for lamp in body["room"]["lamps"]} == {
        "ceiling": True,
        "floor": False,
        "shelf": True,
    }
    assert body["room"] == state_room(client)


def test_lamp_going_offline_during_command_is_skipped_and_marked_offline(
    client: TestClient, driver: FakeDriver
) -> None:
    driver.set_online("dev-c", False)  # the store still says online
    response = post(client, {"power": True})
    assert response.status_code == 200
    body = response.json()
    assert body["skipped_offline"] == ["shelf"]
    assert body["failed"] == []
    lamps = {lamp["id"]: lamp for lamp in body["room"]["lamps"]}
    assert lamps["shelf"]["online"] is False
    assert lamps["ceiling"]["power"] is True and lamps["floor"]["power"] is True


def test_every_lamp_failing_is_502(client: TestClient, driver: FakeDriver) -> None:
    for device in ("dev-a", "dev-b", "dev-c"):
        driver.fail_next(device)
    response = post(client, {"power": True})
    assert response.status_code == 502
    assert response.json() == {"detail": "room command failed"}
    assert set(powers(client).values()) == {False}


def test_failure_plus_offline_without_success_is_502(
    client: TestClient, driver: FakeDriver
) -> None:
    driver.fail_next("dev-a")
    driver.fail_next("dev-b")
    driver.set_online("dev-c", False)
    assert post(client, {"power": True}).status_code == 502
    assert state_room(client)["lamps"][2]["online"] is False


def test_every_attempted_lamp_going_offline_is_409_room_offline(
    client: TestClient, driver: FakeDriver
) -> None:
    for device in ("dev-a", "dev-b", "dev-c"):
        driver.set_online(device, False)  # store still says online
    response = post(client, {"power": True})
    assert response.status_code == 409
    assert response.json() == {"detail": "room offline"}
    assert not any(lamp["online"] for lamp in state_room(client)["lamps"])
    assert post(client, {"power": True}).json() == {"detail": "room has no online lamps"}


def test_one_failing_lamp_does_not_stop_the_rest(client: TestClient, driver: FakeDriver) -> None:
    driver.fail_next("dev-a")  # first lamp in the room
    post(client, {"power": True})
    assert powers(client) == {"ceiling": False, "floor": True, "shelf": True}


def test_lamps_are_commanded_concurrently(driver: FakeDriver, store: ConfigStore) -> None:
    app = create_app(driver, store, known_devices=lambda: driver.device_ids())
    real_apply = driver.apply
    started: list[str] = []
    gate: asyncio.Event | None = None

    async def slow_apply(device_id: str, command: LampCommand) -> LampState:
        nonlocal gate
        if gate is None:
            gate = asyncio.Event()
        started.append(device_id)
        if len(started) == 3:
            gate.set()
        # sequential calls would never reach 3 started before the first returns
        await asyncio.wait_for(gate.wait(), timeout=2)
        return await real_apply(device_id, command)

    driver.apply = slow_apply  # type: ignore[method-assign]
    with TestClient(app) as c:
        response = post(c, {"power": True})
    assert response.status_code == 200
    assert sorted(started) == ["dev-a", "dev-b", "dev-c"]
    assert response.json()["failed"] == []


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"power": "true"},
        {"power": 1},
        {"power": None},
        {"power": True, "brightness": 50},
        {"power": True, "extra": 1},
        [True],
    ],
)
def test_invalid_body_is_422_report_and_sends_nothing(
    client: TestClient, driver: FakeDriver, body: Any
) -> None:
    response = post(client, body)
    assert response.status_code == 422
    data = response.json()
    assert data["valid"] is False and data["unassigned"] == []
    assert data["issues"] and all(i["line"] is None for i in data["issues"])
    assert driver.sent == []


def test_missing_config_is_404(driver: FakeDriver, tmp_path: Path) -> None:
    app = create_app(driver, ConfigStore(tmp_path / "x.yaml"), known_devices=lambda: ["dev-a"])
    with TestClient(app) as c:
        response = post(c, {"power": True})
    assert response.status_code == 404
    assert response.json() == {"detail": "config not found"}


def test_invalid_config_is_the_state_422_report(driver: FakeDriver, store: ConfigStore) -> None:
    store.path.write_text("rooms: [")
    app = create_app(driver, store, known_devices=lambda: ["dev-a"])
    with TestClient(app) as c:
        response = post(c, {"power": True})
        expected = c.get("/api/state")
    assert response.status_code == 422
    assert response.json() == expected.json()


def test_missing_state_store_is_503(driver: FakeDriver, store: ConfigStore) -> None:
    app = create_app(driver, store, known_devices=lambda: ["dev-a"])
    del app.state.state_store
    with TestClient(app) as c:
        response = post(c, {"power": True})
    assert response.status_code == 503


def _raise_for(driver: FakeDriver, devices: set[str]) -> None:
    real_apply = driver.apply

    async def apply(device_id: str, command: LampCommand) -> LampState:
        if device_id in devices:
            raise RuntimeError("boom")
        return await real_apply(device_id, command)

    driver.apply = apply  # type: ignore[method-assign]


def test_unexpected_exception_in_one_lamp_is_reported_as_failed(
    driver: FakeDriver, store: ConfigStore
) -> None:
    _raise_for(driver, {"dev-b"})
    app = create_app(driver, store, known_devices=lambda: driver.device_ids())
    with TestClient(app, raise_server_exceptions=False) as c:
        response = post(c, {"power": True})
        assert response.status_code == 200
        assert response.json()["failed"] == ["floor"]
        assert powers(c) == {"ceiling": True, "floor": False, "shelf": True}


def test_unexpected_exception_in_every_lamp_is_502(driver: FakeDriver, store: ConfigStore) -> None:
    _raise_for(driver, {"dev-a", "dev-b", "dev-c"})
    app = create_app(driver, store, known_devices=lambda: driver.device_ids())
    with TestClient(app, raise_server_exceptions=False) as c:
        response = post(c, {"power": True})
        assert response.status_code == 502
        assert response.json() == {"detail": "room command failed"}


def test_store_offline_but_driver_online_lamp_is_skipped_and_untouched(
    client: TestClient, driver: FakeDriver
) -> None:
    client.app.state.state_store.mark_offline("dev-b")  # type: ignore[attr-defined]
    assert driver._states["dev-b"].online is True  # the lamp recovered, the store does not know
    before = next(lamp for lamp in state_room(client)["lamps"] if lamp["id"] == "floor")
    response = post(client, {"power": True})
    assert response.status_code == 200
    body = response.json()
    assert body["skipped_offline"] == ["floor"]
    assert body["failed"] == []
    assert all(dev != "dev-b" for dev, _ in driver.sent)
    after = next(lamp for lamp in body["room"]["lamps"] if lamp["id"] == "floor")
    assert after == before
    assert (after["online"], after["power"]) == (False, False)
    assert powers(client) == {"ceiling": True, "floor": False, "shelf": True}


def test_power_false_on_all_off_room_sends_nothing(client: TestClient, driver: FakeDriver) -> None:
    response = post(client, {"power": False})
    assert response.status_code == 200
    assert response.json()["failed"] == [] and response.json()["skipped_offline"] == []
    assert driver.sent == []


def test_overlapping_room_commands_are_serialized_per_device(
    driver: FakeDriver, store: ConfigStore
) -> None:
    app = create_app(driver, store, known_devices=lambda: driver.device_ids())
    real_apply = driver.apply
    active: dict[str, int] = {}
    peak: dict[str, int] = {}

    async def slow_apply(device_id: str, command: LampCommand) -> LampState:
        active[device_id] = active.get(device_id, 0) + 1
        peak[device_id] = max(peak.get(device_id, 0), active[device_id])
        await asyncio.sleep(0.02)
        try:
            return await real_apply(device_id, command)
        finally:
            active[device_id] -= 1

    driver.apply = slow_apply  # type: ignore[method-assign]

    from concurrent.futures import ThreadPoolExecutor

    with TestClient(app) as c, ThreadPoolExecutor(2) as pool:
        futures = [pool.submit(post, c, {"power": p}) for p in (True, False)]
        responses = [f.result() for f in futures]
    assert [r.status_code for r in responses] == [200, 200]
    assert max(peak.values()) == 1
    states = {d: asyncio.run(driver.get_state(d)).power for d in ("dev-a", "dev-b", "dev-c")}
    assert len(set(states.values())) == 1  # all lamps agree after both finish
