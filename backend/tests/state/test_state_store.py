import asyncio
import time
from dataclasses import replace

import pytest

from smarthouse.drivers import Color, LampCommand, LampState, UnknownDeviceError
from smarthouse.drivers.fake import FakeDriver
from smarthouse.state import StateStore

pytestmark = pytest.mark.anyio

OFFLINE_DEFAULT = LampState(
    power=False,
    brightness=100,
    color_temp=50,
    color=None,
    mode="white",
    online=False,
    supports_color=False,
    supports_color_temp=False,
)


def make(*ids: str, offline: tuple[str, ...] = ()) -> tuple[FakeDriver, StateStore]:
    driver = FakeDriver()
    for device_id in ids:
        driver.register(device_id, online=device_id not in offline)
    return driver, StateStore(driver, lambda: list(ids))


async def test_load_reads_initial_state_from_driver() -> None:
    driver, store = make("a", "b")
    await driver.apply("b", LampCommand(power=True, brightness=25))
    await store.load()
    assert store.get("a") == await driver.get_state("a")
    assert store.get("b").power is True
    assert store.get("b").brightness == 25
    assert list(store.snapshot()) == ["a", "b"]


async def test_offline_lamp_is_loaded_as_offline_without_raising() -> None:
    _, store = make("a", "b", offline=("b",))
    await store.load()
    assert store.get("a").online is True
    assert store.get("b") == OFFLINE_DEFAULT


async def test_never_read_offline_lamp_does_not_advertise_color() -> None:
    _, store = make("b", offline=("b",))
    await store.load()
    assert store.get("b").supports_color is False


async def test_read_lamp_marked_offline_keeps_supports_color() -> None:
    driver, store = make("a")
    await store.load()
    assert store.get("a").supports_color is True
    store.mark_offline("a")
    assert (store.get("a").online, store.get("a").supports_color) == (False, True)
    driver.set_online("a", False)
    await store.load()  # a failed re-read keeps the last known capability
    assert (store.get("a").online, store.get("a").supports_color) == (False, True)


async def test_device_unknown_to_driver_is_loaded_as_offline() -> None:
    driver = FakeDriver()
    store = StateStore(driver, lambda: ["ghost"])
    await store.load()
    assert store.get("ghost") == OFFLINE_DEFAULT


async def test_get_unknown_device_raises() -> None:
    _, store = make("a")
    await store.load()
    with pytest.raises(UnknownDeviceError):
        store.get("nope")
    with pytest.raises(UnknownDeviceError):
        store.record("nope", OFFLINE_DEFAULT)
    with pytest.raises(UnknownDeviceError):
        store.mark_offline("nope")


async def test_get_before_load_raises() -> None:
    _, store = make("a")
    with pytest.raises(UnknownDeviceError):
        store.get("a")


async def test_load_follows_known_devices_provider() -> None:
    driver = FakeDriver()
    driver.register("a")
    driver.register("b")
    ids = ["a", "b"]
    store = StateStore(driver, lambda: list(ids))
    await store.load()
    ids.remove("a")
    await store.load()
    assert list(store.snapshot()) == ["b"]


async def test_desired_values_kept_while_off() -> None:
    driver, store = make("a")
    await store.load()
    state = await driver.apply("a", LampCommand(brightness=25))
    store.record("a", state)
    state = await driver.apply("a", LampCommand(color_temp=75))
    store.record("a", state)
    got = store.get("a")
    assert got.power is False
    assert (got.brightness, got.color_temp) == (25, 75)


async def test_brightness_zero_from_device_keeps_desired_brightness() -> None:
    driver, store = make("a")
    await store.load()
    store.record("a", replace(store.get("a"), power=True, brightness=50))
    store.record("a", replace(store.get("a"), power=False, brightness=0))
    got = store.get("a")
    assert got.power is False
    assert got.brightness == 50


async def test_mark_offline_keeps_desired_values() -> None:
    driver, store = make("a")
    await store.load()
    state = await driver.apply("a", LampCommand(power=True, brightness=75, color=Color(h=10, s=90)))
    store.record("a", state)
    store.mark_offline("a")
    got = store.get("a")
    assert got.online is False
    assert (got.brightness, got.color, got.mode) == (75, Color(h=10, s=90), "color")


async def test_listeners_fire_only_on_change() -> None:
    driver, store = make("a")
    events: list[tuple[str, LampState]] = []
    store.subscribe(lambda device_id, state: events.append((device_id, state)))
    await store.load()
    events.clear()
    state = await driver.apply("a", LampCommand(power=True))
    store.record("a", state)
    store.record("a", state)
    assert events == [("a", state)]
    store.mark_offline("a")
    store.mark_offline("a")
    assert len(events) == 2
    assert events[-1][1].online is False


async def test_snapshot_is_a_copy() -> None:
    _, store = make("a")
    await store.load()
    store.snapshot().clear()
    assert "a" in store.snapshot()


class StubDriver(FakeDriver):
    """FakeDriver with injectable delay/exception on get_state."""

    def __init__(self) -> None:
        super().__init__()
        self.delay = 0.0
        self.raises: dict[str, Exception] = {}
        self.gate: asyncio.Event | None = None

    async def get_state(self, device_id: str) -> LampState:
        if self.gate is not None:
            await self.gate.wait()
        if self.delay:
            await asyncio.sleep(self.delay)
        if device_id in self.raises:
            raise self.raises[device_id]
        return await super().get_state(device_id)


async def test_non_driver_error_in_load_marks_lamp_offline_and_continues() -> None:
    driver = StubDriver()
    driver.register("a")
    driver.register("b")
    driver.raises["a"] = TimeoutError()
    store = StateStore(driver, lambda: ["a", "b"])
    await store.load()
    assert store.get("a") == OFFLINE_DEFAULT
    assert store.get("b").online is True


async def test_failed_reload_keeps_desired_values() -> None:
    driver = StubDriver()
    driver.register("a")
    store = StateStore(driver, lambda: ["a"])
    await store.load()
    store.record("a", replace(store.get("a"), power=True, brightness=25))
    driver.raises["a"] = OSError("boom")
    await store.load()
    got = store.get("a")
    assert (got.online, got.brightness) == (False, 25)


async def test_load_reads_lamps_concurrently() -> None:
    driver = StubDriver()
    ids = [f"l{i}" for i in range(8)]
    for device_id in ids:
        driver.register(device_id)
    driver.delay = 0.2
    store = StateStore(driver, lambda: ids)
    start = time.monotonic()
    await store.load()
    assert time.monotonic() - start < 0.2 * 3
    assert len(store.snapshot()) == 8


async def test_record_during_load_is_not_overwritten_by_older_read() -> None:
    driver = StubDriver()
    driver.register("a")
    store = StateStore(driver, lambda: ["a"])
    await store.load()
    driver.gate = asyncio.Event()
    task = asyncio.create_task(store.load())
    await asyncio.sleep(0.01)
    newer = replace(store.get("a"), power=True, brightness=75)
    store.record("a", newer)
    driver.gate.set()
    await task
    assert store.get("a") == newer


async def test_raising_listener_does_not_skip_others_or_abort_load() -> None:
    _, store = make("a", "b")
    seen: list[str] = []

    def bad(device_id: str, state: LampState) -> None:
        raise RuntimeError("bad listener")

    store.subscribe(bad)
    store.subscribe(lambda device_id, state: seen.append(device_id))
    await store.load()
    assert seen == ["a", "b"]
    assert store.get("b").online is True


async def test_listener_may_unsubscribe_during_notification() -> None:
    _, store = make("a")
    calls: list[int] = []

    def first(device_id: str, state: LampState) -> None:
        calls.append(1)
        store._listeners.clear()

    store.subscribe(first)
    store.subscribe(lambda device_id, state: calls.append(2))
    await store.load()
    assert calls == [1, 2]


async def test_raising_known_devices_provider_keeps_current_ids() -> None:
    driver = FakeDriver()
    driver.register("a")
    fail = False

    def provider() -> list[str]:
        if fail:
            raise RuntimeError("db down")
        return ["a"]

    store = StateStore(driver, provider)
    await store.load()
    fail = True
    await store.load()
    assert list(store.snapshot()) == ["a"]


async def test_load_new_reads_only_unseen_ids_and_drops_the_gone_ones() -> None:
    driver = FakeDriver()
    ids = ["a", "b"]
    for device in ("a", "b", "c"):
        driver.register(device)
    store = StateStore(driver, lambda: ids)
    await store.load()
    ids[:] = ["b", "c"]
    driver.set_online("b", False)  # would turn offline if it were read again
    await store.load_new()
    assert {i: s.online for i, s in store.snapshot().items()} == {"b": True, "c": True}


async def test_load_new_keeps_the_ids_when_the_provider_fails() -> None:
    driver = FakeDriver()
    driver.register("a")
    broken = False

    def provider() -> list[str]:
        if broken:
            raise RuntimeError("no database")
        return ["a"]

    store = StateStore(driver, provider)
    await store.load()
    broken = True
    await store.load_new()
    assert list(store.snapshot()) == ["a"]


async def test_forget_drops_the_lamp_and_tells_listeners_it_is_offline() -> None:
    _, store = make("a", "b")
    await store.load()
    seen: list[tuple[str, LampState]] = []
    store.subscribe(lambda device_id, state: seen.append((device_id, state)))
    store.forget("a")
    assert list(store.snapshot()) == ["b"]
    with pytest.raises(UnknownDeviceError):
        store.get("a")
    assert seen == [("a", OFFLINE_DEFAULT)]
    store.forget("a")  # unknown: nothing to do
    assert len(seen) == 1


async def test_a_read_in_flight_does_not_bring_a_forgotten_lamp_back() -> None:
    started, release = asyncio.Event(), asyncio.Event()

    class SlowDriver(FakeDriver):
        async def get_state(self, device_id: str) -> LampState:
            started.set()
            await release.wait()
            return await super().get_state(device_id)

    driver = SlowDriver()
    driver.register("a")
    store = StateStore(driver, lambda: ["a"])
    reading = asyncio.create_task(store.load_new())
    await started.wait()
    store.forget("a")
    release.set()
    await reading
    assert store.snapshot() == {}


# --- last_color (PRD 02 section 6, ADR-16) -----------------------------------------------

RED = Color(h=0, s=100)
BLUE = Color(h=240, s=80)


async def test_last_color_is_none_until_a_color_is_seen() -> None:
    _, store = make("a")
    assert store.last_color("a") is None
    await store.load()
    assert store.last_color("a") is None
    assert store.last_color("ghost") is None


async def test_last_color_survives_white_and_follows_the_newest_color() -> None:
    _, store = make("a")
    await store.load()
    white = store.get("a")
    store.record("a", replace(white, color=RED, mode="color"))
    assert store.last_color("a") == RED
    store.record("a", white)
    assert (store.get("a").color, store.last_color("a")) == (None, RED)
    store.record("a", replace(white, color=BLUE, mode="color"))
    store.record("a", white)
    assert store.last_color("a") == BLUE


async def test_last_color_survives_offline_and_reload() -> None:
    driver, store = make("a")
    await driver.apply("a", LampCommand(power=True, color=RED))
    await store.load()  # a color read from the lamp counts too
    await driver.apply("a", LampCommand(color_temp=50))
    store.mark_offline("a")
    await store.load()
    assert store.get("a").color is None
    assert store.last_color("a") == RED


async def test_last_color_is_already_set_when_listeners_run() -> None:
    _, store = make("a")
    await store.load()
    seen: list[Color | None] = []
    store.subscribe(lambda device_id, _: seen.append(store.last_color(device_id)))
    store.record("a", replace(store.get("a"), color=RED, mode="color"))
    assert seen == [RED]


async def test_forget_drops_last_color() -> None:
    _, store = make("a")
    await store.load()
    store.record("a", replace(store.get("a"), color=RED, mode="color"))
    store.forget("a")
    assert store.last_color("a") is None
    await store.load_new()  # added again: starts from scratch
    assert store.last_color("a") is None
