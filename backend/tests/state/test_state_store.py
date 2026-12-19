from dataclasses import replace

import pytest

from smarthouse.drivers import Color, LampCommand, LampState, UnknownDeviceError
from smarthouse.drivers.fake import FakeDriver
from smarthouse.state import StateStore

pytestmark = pytest.mark.anyio

OFFLINE_DEFAULT = LampState(
    power=False, brightness=100, color_temp=50, color=None, mode="white", online=False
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
