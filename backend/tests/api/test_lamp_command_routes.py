import asyncio
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from smarthouse.config import ConfigStore
from smarthouse.drivers import DeviceOfflineError, LampCommand, LampState
from smarthouse.drivers.fake import FakeDriver
from smarthouse.main import create_app

YAML = """\
rooms:
  - id: living
    name: Living
    lamps:
      - id: ceiling
        name: Ceiling
        device: dev-a
      - id: floor
        name: Floor
        device: dev-b
"""

URL = "/api/lamps/ceiling/command"


@pytest.fixture
def driver() -> FakeDriver:
    fake = FakeDriver()
    for device in ("dev-a", "dev-b"):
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


def post(client: TestClient, body: dict[str, Any], lamp: str = "ceiling") -> Any:
    return client.post(f"/api/lamps/{lamp}/command", json=body)


def lamp_in_state(client: TestClient, lamp: str = "ceiling") -> dict[str, Any]:
    rooms = client.get("/api/state").json()["rooms"]
    found: dict[str, Any] = {item["id"]: item for r in rooms for item in r["lamps"]}[lamp]
    return found


def sent(driver: FakeDriver, device: str = "dev-a") -> list[dict[str, Any]]:
    return [payload for dev, payload in driver.sent if dev == device]


def test_response_shape_equals_state_lamp(client: TestClient) -> None:
    response = post(client, {"power": True, "brightness": 50})
    assert response.status_code == 200
    assert response.json() == lamp_in_state(client)
    assert set(response.json()) == {
        "id", "name", "online", "power", "brightness", "color_temp", "color", "mode",
        "supports_color", "supports_color_temp", "last_color",
    }  # fmt: skip
    assert response.json()["supports_color"] is True


NO_COLOR_REPORT = {
    "valid": False,
    "issues": [
        {
            "path": ["color"],
            "message": "this lamp does not support color",
            "line": None,
            "column": None,
        }
    ],
    "unassigned": [],
}


@pytest.fixture
def white_client(driver: FakeDriver, store: ConfigStore) -> Any:
    """The app with `ceiling` being a lamp without color."""
    driver.register("dev-a", supports_color=False)
    app = create_app(driver, store, known_devices=lambda: driver.device_ids())
    with TestClient(app) as c:
        yield c


@pytest.mark.parametrize("power", [True, False])
@pytest.mark.parametrize("extra", [{}, {"power": True}, {"power": False}, {"brightness": 25}])
def test_color_to_lamp_without_color_is_422_and_changes_nothing(
    white_client: TestClient, driver: FakeDriver, power: bool, extra: dict[str, Any]
) -> None:
    post(white_client, {"power": power})
    before = lamp_in_state(white_client)
    assert (before["power"], before["supports_color"]) == (power, False)
    driver.sent.clear()
    response = post(white_client, {"color": {"h": 120, "s": 80}, **extra})
    assert response.status_code == 422
    assert response.json() == NO_COLOR_REPORT
    assert sent(driver) == []
    assert lamp_in_state(white_client) == before
    ok = post(white_client, {"brightness": 25})
    assert ok.status_code == 200
    assert ok.json()["supports_color"] is False


def test_color_to_an_unreachable_lamp_without_color_is_still_409(
    white_client: TestClient, driver: FakeDriver
) -> None:
    driver.set_online("dev-a", False)
    for _ in range(2):  # the store learns it is offline, then probes it
        assert post(white_client, {"power": True}).status_code == 409
    assert post(white_client, {"color": {"h": 1, "s": 1}}).status_code == 409


def test_color_support_is_read_before_judging_a_lamp_never_read(
    driver: FakeDriver, store: ConfigStore
) -> None:
    """The placeholder of a lamp offline since startup says `supports_color: false`."""
    driver.set_online("dev-a", False)
    app = create_app(driver, store, known_devices=lambda: driver.device_ids(), reconnect_tick=3600)
    with TestClient(app) as client:
        assert lamp_in_state(client)["supports_color"] is False
        driver.set_online("dev-a", True)
        assert post(client, {"color": {"h": 1, "s": 1}}).status_code == 200


@pytest.fixture
def dim_client(driver: FakeDriver, store: ConfigStore) -> Any:
    """The app with `ceiling` having only power and brightness."""
    driver.register("dev-a", supports_color=False, supports_color_temp=False)
    with TestClient(create_app(driver, store, known_devices=driver.device_ids)) as c:
        yield c


@pytest.mark.parametrize("power", [True, False])
@pytest.mark.parametrize("extra", [{}, {"power": True}, {"power": False}, {"brightness": 25}])
def test_color_temp_to_a_brightness_only_lamp_is_422_and_changes_nothing(
    dim_client: TestClient, driver: FakeDriver, power: bool, extra: dict[str, Any]
) -> None:
    post(dim_client, {"power": power})
    before = lamp_in_state(dim_client)
    assert (before["power"], before["supports_color_temp"]) == (power, False)
    driver.sent.clear()
    response = post(dim_client, {"color_temp": 25, **extra})
    assert response.status_code == 422
    assert [(i["path"], i["message"]) for i in response.json()["issues"]] == [
        (["color_temp"], "this lamp does not support color temperature")
    ]
    assert sent(driver) == []
    assert lamp_in_state(dim_client) == before


def test_brightness_only_lamp_is_turned_on_without_a_temperature(
    dim_client: TestClient, driver: FakeDriver
) -> None:
    """Asserted on the command: a driver may drop a temperature it cannot send."""
    commands: list[LampCommand] = []
    apply = driver.apply

    async def spy(device_id: str, command: LampCommand) -> LampState:
        commands.append(command)
        return await apply(device_id, command)

    driver.apply = spy  # type: ignore[method-assign]
    assert post(dim_client, {"brightness": 25}).status_code == 200  # off: only stored
    body = post(dim_client, {"power": True}).json()
    assert (body["power"], body["brightness"]) == (True, 25)
    assert commands == [LampCommand(power=True, brightness=25)]


def test_color_temp_takes_a_color_lamp_without_temperature_back_to_white(
    driver: FakeDriver, store: ConfigStore
) -> None:
    driver.register("dev-a", supports_color_temp=False)
    with TestClient(create_app(driver, store, known_devices=driver.device_ids)) as client:
        assert post(client, {"power": True, "color": {"h": 1, "s": 1}}).json()["mode"] == "color"
        response = post(client, {"color_temp": 50})
        assert (response.status_code, response.json()["mode"]) == (200, "white")


def test_color_temp_support_is_read_before_judging_a_lamp_never_read(
    driver: FakeDriver, store: ConfigStore
) -> None:
    driver.set_online("dev-a", False)
    app = create_app(driver, store, known_devices=driver.device_ids, reconnect_tick=3600)
    with TestClient(app) as client:
        assert lamp_in_state(client)["supports_color_temp"] is False
        driver.set_online("dev-a", True)
        assert post(client, {"color_temp": 25}).status_code == 200


def test_off_to_on_no_fields_uses_stored(client: TestClient, driver: FakeDriver) -> None:
    post(client, {"brightness": 25})
    post(client, {"color_temp": 75})
    assert sent(driver) == []
    response = post(client, {"power": True})
    assert response.json()["power"] is True
    assert sent(driver) == [{"power": True, "brightness": 25, "color_temp": 75}]


def test_off_to_on_with_new_brightness(client: TestClient, driver: FakeDriver) -> None:
    post(client, {"color_temp": 0})
    post(client, {"power": True, "brightness": 75})
    assert sent(driver) == [{"power": True, "brightness": 75, "color_temp": 0}]


def test_on_to_off_power_false_keeps_brightness(client: TestClient, driver: FakeDriver) -> None:
    post(client, {"power": True, "brightness": 50})
    response = post(client, {"power": False})
    assert response.json()["power"] is False
    assert response.json()["brightness"] == 50
    assert sent(driver)[-1] == {"power": False}


def test_brightness_zero_is_power_off_and_keeps_last_step(
    client: TestClient, driver: FakeDriver
) -> None:
    post(client, {"power": True, "brightness": 25})
    response = post(client, {"brightness": 0})
    assert response.json() | {} == lamp_in_state(client)
    assert response.json()["power"] is False
    assert response.json()["brightness"] == 25
    assert sent(driver)[-1] == {"power": False}
    post(client, {"power": True})
    assert sent(driver)[-1] == {"power": True, "brightness": 25, "color_temp": 50}


def test_brightness_zero_while_off_sends_nothing(client: TestClient, driver: FakeDriver) -> None:
    response = post(client, {"brightness": 0})
    assert response.status_code == 200
    assert response.json()["power"] is False
    assert response.json()["brightness"] == 100
    assert sent(driver) == []


def test_off_with_brightness_zero_and_color_temp_stores_it(
    client: TestClient, driver: FakeDriver
) -> None:
    post(client, {"power": True})
    response = post(client, {"brightness": 0, "color_temp": 25})
    assert response.json()["power"] is False
    assert response.json()["color_temp"] == 25
    assert sent(driver)[-1] == {"power": False}


def test_field_changes_while_off_are_stored_only(client: TestClient, driver: FakeDriver) -> None:
    response = post(client, {"brightness": 1, "color_temp": 100})
    assert response.status_code == 200
    body = response.json()
    assert (body["power"], body["brightness"], body["color_temp"]) == (False, 1, 100)
    assert body == lamp_in_state(client)
    assert driver.sent == []
    assert asyncio.run(driver.get_state("dev-a")).power is False


def test_on_lamp_gets_only_changed_fields(client: TestClient, driver: FakeDriver) -> None:
    post(client, {"power": True})
    post(client, {"brightness": 75})
    assert sent(driver)[-1] == {"brightness": 75}
    post(client, {"color_temp": 25})
    assert sent(driver)[-1] == {"color_temp": 25}


def test_color_then_color_temp_switches_mode(client: TestClient, driver: FakeDriver) -> None:
    post(client, {"power": True})
    body = post(client, {"color": {"h": 120, "s": 80}}).json()
    assert (body["mode"], body["color"]) == ("color", {"h": 120, "s": 80})
    assert sent(driver)[-1] == {"color": {"h": 120, "s": 80}}
    body = post(client, {"color_temp": 75}).json()
    assert (body["mode"], body["color"], body["color_temp"]) == ("white", None, 75)


def test_color_while_off_comes_up_in_color_mode(client: TestClient, driver: FakeDriver) -> None:
    body = post(client, {"color": {"h": 10, "s": 20}}).json()
    assert (body["power"], body["mode"]) == (False, "color")
    assert driver.sent == []
    post(client, {"power": True})
    assert sent(driver) == [{"power": True, "brightness": 100, "color": {"h": 10, "s": 20}}]


def test_repeated_identical_command_is_idempotent(client: TestClient, driver: FakeDriver) -> None:
    first = post(client, {"power": True, "brightness": 50, "color_temp": 25}).json()
    second = post(client, {"power": True, "brightness": 50, "color_temp": 25}).json()
    assert first == second == lamp_in_state(client)
    off1 = post(client, {"power": False}).json()
    off2 = post(client, {"power": False}).json()
    assert off1 == off2
    assert sent(driver).count({"power": False}) == 1


def test_other_lamp_is_untouched(client: TestClient, driver: FakeDriver) -> None:
    post(client, {"power": True})
    assert lamp_in_state(client, "floor")["power"] is False
    assert sent(driver, "dev-b") == []


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"brightness": 10},
        {"brightness": -1},
        {"color_temp": 30},
        {"power": True, "brightness": 0},
        {"color": {"h": 1, "s": 1}, "color_temp": 25},
        {"color": {"h": 361, "s": 10}},
        {"color": {"h": 10, "s": 101}},
        {"color": {"h": -1, "s": 10}},
        {"color": {"h": 10}},
        {"color": {"h": 10.5, "s": 10}},
        {"color": {"h": 10, "s": 10, "v": 1}},
        {"power": "yes"},
        {"power": 1},
        {"brightness": True},
        {"brightness": "50"},
        {"brightness": 50.0},
        {"color_temp": None, "extra": 1},
        {"unknown": 1},
    ],
)
def test_invalid_body_is_422_and_changes_nothing(
    client: TestClient, driver: FakeDriver, body: dict[str, Any]
) -> None:
    before = lamp_in_state(client)
    response = post(client, body)
    assert response.status_code == 422
    assert_report(response.json())
    assert lamp_in_state(client) == before
    assert driver.sent == []


def assert_report(body: dict[str, Any]) -> dict[str, Any]:
    assert set(body) == {"valid", "issues", "unassigned"}
    assert body["valid"] is False and body["unassigned"] == [] and body["issues"]
    for issue in body["issues"]:
        assert set(issue) == {"path", "message", "line", "column"}
        assert issue["line"] is None and issue["column"] is None
        assert isinstance(issue["message"], str) and issue["message"]
    return body["issues"][0]  # type: ignore[no-any-return]


def test_adr09_error_is_report_with_empty_path(client: TestClient) -> None:
    response = post(client, {"power": True, "brightness": 0})
    issue = assert_report(response.json())
    assert issue["path"] == []
    assert "brightness 0" in issue["message"]


def test_schema_error_path_is_the_field_without_loc_source(client: TestClient) -> None:
    assert assert_report(post(client, {"color": {"h": 1.5, "s": 1}}).json())["path"] == [
        "color",
        "h",
    ]
    assert assert_report(post(client, {"power": "yes"}).json())["path"] == ["power"]
    assert assert_report(post(client, {"unknown": 1}).json())["path"] == ["unknown"]


def test_malformed_json_has_empty_path(client: TestClient) -> None:
    response = client.post(URL, content="{", headers={"content-type": "application/json"})
    assert response.status_code == 422
    assert assert_report(response.json())["path"] == []


def test_non_object_body_is_422(client: TestClient) -> None:
    headers = {"content-type": "application/json"}
    assert client.post(URL, content="[1]", headers=headers).status_code == 422
    assert client.post(URL, content="{", headers=headers).status_code == 422


def test_openapi_and_non_api_routes_unaffected(client: TestClient) -> None:
    schema = client.get("/openapi.json")
    assert schema.status_code == 200
    op = schema.json()["paths"]["/api/lamps/{lamp_id}/command"]["post"]
    assert op["responses"]["422"]["content"]["application/json"]["schema"]["$ref"].endswith(
        "/ConfigReport"
    )
    assert client.get("/api/health").json() == {"status": "ok"}
    assert client.get("/docs").status_code == 200


def test_unknown_lamp_is_404(client: TestClient) -> None:
    response = post(client, {"power": True}, lamp="nope")
    assert response.status_code == 404
    assert response.json() == {"detail": "lamp not found"}


def test_device_id_is_not_a_lamp_id(client: TestClient) -> None:
    assert post(client, {"power": True}, lamp="dev-a").status_code == 404


def test_missing_config_is_404(driver: FakeDriver, tmp_path: Path) -> None:
    app = create_app(driver, ConfigStore(tmp_path / "x.yaml"), known_devices=lambda: ["dev-a"])
    with TestClient(app) as c:
        response = post(c, {"power": True})
    assert response.status_code == 404
    assert response.json() == {"detail": "config not found"}


def test_invalid_config_is_422_report(driver: FakeDriver, store: ConfigStore) -> None:
    store.path.write_text("rooms: [")
    app = create_app(driver, store, known_devices=lambda: ["dev-a"])
    with TestClient(app) as c:
        response = post(c, {"power": True})
    assert response.status_code == 422
    assert response.json()["valid"] is False
    assert response.json()["issues"][0]["line"] == 1
    assert response.json() == client_state_422(driver, store)


def client_state_422(driver: FakeDriver, store: ConfigStore) -> dict[str, Any]:
    app = create_app(driver, store, known_devices=lambda: ["dev-a"])
    with TestClient(app) as c:
        body: dict[str, Any] = c.get("/api/state").json()
    return body


def test_missing_state_store_is_503(driver: FakeDriver, store: ConfigStore) -> None:
    app = create_app(driver, store, known_devices=lambda: ["dev-a"])
    del app.state.state_store
    with TestClient(app) as c:
        response = post(c, {"power": True})
    assert response.status_code == 503


def test_offline_lamp_is_409_and_keeps_desired_values(
    client: TestClient, driver: FakeDriver
) -> None:
    post(client, {"brightness": 25, "color_temp": 75})
    driver.set_online("dev-a", False)
    response = post(client, {"power": True, "brightness": 100})
    assert response.status_code == 409
    assert response.json() == {"detail": "lamp offline"}
    lamp = lamp_in_state(client)
    assert (lamp["online"], lamp["power"], lamp["brightness"], lamp["color_temp"]) == (
        False,
        False,
        25,
        75,
    )


def test_lamp_that_went_offline_after_load_is_marked_offline(
    client: TestClient, driver: FakeDriver
) -> None:
    post(client, {"power": True, "brightness": 50})
    driver.set_online("dev-a", False)
    assert post(client, {"brightness": 25}).status_code == 409
    lamp = lamp_in_state(client)
    assert (lamp["online"], lamp["power"], lamp["brightness"]) == (False, True, 50)


def test_offline_lamp_recovers_when_driver_is_back(client: TestClient, driver: FakeDriver) -> None:
    driver.set_online("dev-a", False)
    assert post(client, {"power": True}).status_code == 409
    driver.set_online("dev-a", True)
    response = post(client, {"power": True, "brightness": 75})
    assert response.status_code == 200
    assert response.json()["online"] is True
    assert response.json()["power"] is True


def test_driver_failure_is_502_and_changes_nothing(client: TestClient, driver: FakeDriver) -> None:
    post(client, {"power": True, "brightness": 50})
    before = lamp_in_state(client)
    driver.fail_next("dev-a")
    response = post(client, {"brightness": 100})
    assert response.status_code == 502
    assert response.json() == {"detail": "lamp command failed"}
    assert lamp_in_state(client) == before
    assert post(client, {"brightness": 100}).status_code == 200


def test_listeners_see_the_change(driver: FakeDriver, store: ConfigStore) -> None:
    app = create_app(driver, store, known_devices=lambda: driver.device_ids())
    seen: list[tuple[str, LampState]] = []
    app.state.state_store.subscribe(lambda dev, st: seen.append((dev, st)))
    with TestClient(app) as c:
        post(c, {"power": True, "brightness": 25})
    assert seen[-1][0] == "dev-a"
    assert seen[-1][1].power is True
    assert seen[-1][1].brightness == 25


def test_same_lamp_commands_do_not_interleave(driver: FakeDriver, store: ConfigStore) -> None:
    app = create_app(driver, store, known_devices=lambda: driver.device_ids())
    events: list[str] = []
    real_apply = driver.apply

    async def slow_apply(device_id: str, command: LampCommand) -> LampState:
        events.append(f"start {command.brightness}")
        await asyncio.sleep(0.01)
        result = await real_apply(device_id, command)
        events.append(f"end {command.brightness}")
        return result

    driver.apply = slow_apply  # type: ignore[method-assign]

    async def run() -> list[LampState]:
        store_ = app.state.state_store
        await store_.load()
        service = app.state.command_service
        await service.execute("dev-a", LampCommand(power=True))
        events.clear()
        return list(
            await asyncio.gather(
                *(service.execute("dev-a", LampCommand(brightness=b)) for b in (25, 50, 75))
            )
        )

    assert [s.brightness for s in asyncio.run(run())] == [25, 50, 75]
    assert len(events) == 6
    for i in range(0, 6, 2):
        assert events[i].startswith("start") and events[i + 1] == events[i].replace("start", "end")


def test_offline_error_marks_offline_via_store(driver: FakeDriver, store: ConfigStore) -> None:
    async def boom(device_id: str, command: LampCommand) -> LampState:
        raise DeviceOfflineError(device_id)

    app = create_app(driver, store, known_devices=lambda: driver.device_ids())
    driver.apply = boom  # type: ignore[method-assign]
    with TestClient(app) as c:
        assert post(c, {"power": True}).status_code == 409
        assert lamp_in_state(c)["online"] is False


def test_probe_then_apply_failure_is_502_with_probed_state(
    client: TestClient, driver: FakeDriver
) -> None:
    post(client, {"brightness": 25, "color_temp": 75})
    driver.set_online("dev-a", False)
    assert post(client, {"power": True}).status_code == 409  # marked offline
    driver.set_online("dev-a", True)
    driver.fail_next("dev-a")
    # get_state (probe) succeeds, then apply raises a generic DriverError
    response = post(client, {"power": True})
    assert response.status_code == 502
    lamp = lamp_in_state(client)
    assert (lamp["online"], lamp["power"]) == (True, False)
    assert (lamp["brightness"], lamp["color_temp"]) == (25, 75)


def test_non_step_stored_brightness_is_502_not_500(driver: FakeDriver, store: ConfigStore) -> None:
    class OddDriver(FakeDriver):
        async def get_state(self, device_id: str) -> LampState:
            return replace(await super().get_state(device_id), brightness=37)

    odd = OddDriver()
    odd.register("dev-a")
    odd.register("dev-b")
    app = create_app(odd, store, known_devices=lambda: odd.device_ids())
    with TestClient(app, raise_server_exceptions=False) as c:
        response = post(c, {"power": True})
        assert response.status_code == 502
        assert response.json() == {"detail": "lamp command failed"}
    assert odd.sent == []


def test_cancelled_request_still_records_and_releases_lock(
    driver: FakeDriver, store: ConfigStore
) -> None:
    app = create_app(driver, store, known_devices=lambda: driver.device_ids())
    real_apply = driver.apply
    started = asyncio.Event()
    release = asyncio.Event()

    async def slow_apply(device_id: str, command: LampCommand) -> LampState:
        started.set()
        await release.wait()
        return await real_apply(device_id, command)

    driver.apply = slow_apply  # type: ignore[method-assign]

    async def run() -> None:
        state_store = app.state.state_store
        await state_store.load()
        service = app.state.command_service
        caller = asyncio.ensure_future(service.execute("dev-a", LampCommand(power=True)))
        await started.wait()
        caller.cancel()
        with pytest.raises(asyncio.CancelledError):
            await caller
        assert state_store.get("dev-a").power is False  # apply still running
        assert service._locks["dev-a"].locked()
        release.set()
        await asyncio.gather(*list(service._tasks))
        assert state_store.get("dev-a").power is True
        assert not service._locks["dev-a"].locked()

    asyncio.run(run())
