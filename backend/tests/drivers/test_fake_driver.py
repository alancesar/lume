import pytest

from smarthouse.drivers import Driver
from smarthouse.drivers.fake import FakeDriver
from smarthouse.drivers.models import (
    Color,
    DeviceOfflineError,
    DriverError,
    LampCommand,
    LampState,
)

pytestmark = pytest.mark.anyio

DEV = "dev-1"


@pytest.fixture
def driver() -> FakeDriver:
    d = FakeDriver()
    d.register(DEV)
    return d


def test_fake_driver_satisfies_protocol(driver: FakeDriver) -> None:
    d: Driver = driver
    assert d is driver


async def test_default_state(driver: FakeDriver) -> None:
    assert await driver.get_state(DEV) == LampState(
        power=False,
        brightness=100,
        color_temp=50,
        color=None,
        mode="white",
        online=True,
        supports_color=True,
        supports_color_temp=True,
    )


async def test_lamp_without_color_reports_it_and_rejects_color() -> None:
    driver = FakeDriver()
    driver.register(DEV, supports_color=False)
    assert (await driver.get_state(DEV)).supports_color is False
    on = await driver.apply(DEV, LampCommand(power=True))
    assert on.supports_color is False
    driver.sent.clear()
    with pytest.raises(DriverError, match="does not support colour"):
        await driver.apply(DEV, LampCommand(color=Color(120, 80)))
    assert driver.sent == []
    assert await driver.get_state(DEV) == on
    white = await driver.apply(DEV, LampCommand(color_temp=75))
    assert (white.mode, white.supports_color) == ("white", False)


async def test_brightness_only_lamp_never_gets_a_temperature() -> None:
    driver = FakeDriver()
    driver.register(DEV, supports_color=False, supports_color_temp=False)
    on = await driver.apply(DEV, LampCommand(power=True, brightness=25))
    assert (on.supports_color, on.supports_color_temp) == (False, False)
    await driver.apply(DEV, LampCommand(brightness=50, color_temp=0))  # as TinyTuyaDriver
    assert driver.sent == [(DEV, {"power": True, "brightness": 25}), (DEV, {"brightness": 50})]


def test_lamp_state_defaults_to_no_color() -> None:
    state = LampState(False, 100, 50, None, "white", online=True)
    assert state.supports_color is False
    assert state.supports_color_temp is False


@pytest.mark.parametrize("step", [1, 25, 50, 75, 100])
async def test_each_brightness_step(driver: FakeDriver, step: int) -> None:
    state = await driver.apply(DEV, LampCommand(power=True, brightness=step))
    assert state.brightness == step
    assert state.power is True


@pytest.mark.parametrize("step", [0, 25, 50, 75, 100])
async def test_each_color_temp_step(driver: FakeDriver, step: int) -> None:
    state = await driver.apply(DEV, LampCommand(power=True, color_temp=step))
    assert state.color_temp == step
    assert state.mode == "white"


async def test_brightness_zero_powers_off_and_keeps_last_step(driver: FakeDriver) -> None:
    await driver.apply(DEV, LampCommand(power=True, brightness=25))
    state = await driver.apply(DEV, LampCommand(brightness=0))
    assert state.power is False
    assert state.brightness == 25
    state = await driver.apply(DEV, LampCommand(power=True))
    assert state.power is True
    assert state.brightness == 25


async def test_adjust_while_off_sends_nothing_then_power_on_sends_all(
    driver: FakeDriver,
) -> None:
    state = await driver.apply(DEV, LampCommand(brightness=75, color_temp=25))
    assert state.power is False
    assert (state.brightness, state.color_temp) == (75, 25)
    assert driver.sent == []

    state = await driver.apply(DEV, LampCommand(power=True))
    assert state.power is True
    assert driver.sent == [(DEV, {"power": True, "brightness": 75, "color_temp": 25})]


async def test_power_off_sends_only_power(driver: FakeDriver) -> None:
    await driver.apply(DEV, LampCommand(power=True))
    driver.sent.clear()
    await driver.apply(DEV, LampCommand(power=False))
    assert driver.sent == [(DEV, {"power": False})]


async def test_adjust_while_on_sends_changed_fields(driver: FakeDriver) -> None:
    await driver.apply(DEV, LampCommand(power=True))
    driver.sent.clear()
    await driver.apply(DEV, LampCommand(brightness=50))
    assert driver.sent == [(DEV, {"brightness": 50})]


async def test_mode_deduction(driver: FakeDriver) -> None:
    state = await driver.apply(DEV, LampCommand(power=True, color=Color(h=120, s=80)))
    assert state.mode == "color"
    assert state.color == Color(h=120, s=80)
    state = await driver.apply(DEV, LampCommand(color_temp=75))
    assert state.mode == "white"
    assert state.color_temp == 75


async def test_power_on_in_color_mode_sends_color(driver: FakeDriver) -> None:
    await driver.apply(DEV, LampCommand(color=Color(h=10, s=20), brightness=50))
    assert driver.sent == []
    await driver.apply(DEV, LampCommand(power=True))
    assert driver.sent == [(DEV, {"power": True, "brightness": 50, "color": {"h": 10, "s": 20}})]


async def test_offline_raises(driver: FakeDriver) -> None:
    driver.set_online(DEV, False)
    assert await driver.is_online(DEV) is False
    with pytest.raises(DeviceOfflineError):
        await driver.apply(DEV, LampCommand(power=True))
    with pytest.raises(DeviceOfflineError):
        await driver.get_state(DEV)
    assert driver.sent == []
    driver.set_online(DEV, True)
    assert (await driver.apply(DEV, LampCommand(power=True))).power is True


async def test_fail_next_then_recovers(driver: FakeDriver) -> None:
    driver.fail_next(DEV, n=2)
    for _ in range(2):
        with pytest.raises(DriverError):
            await driver.apply(DEV, LampCommand(power=True))
    state = await driver.apply(DEV, LampCommand(power=True))
    assert state.power is True
    assert len(driver.sent) == 1


async def test_failed_apply_does_not_change_state(driver: FakeDriver) -> None:
    driver.fail_next(DEV)
    with pytest.raises(DriverError):
        await driver.apply(DEV, LampCommand(power=True, brightness=25))
    assert (await driver.get_state(DEV)).power is False


async def test_unknown_device(driver: FakeDriver) -> None:
    with pytest.raises(DriverError):
        await driver.get_state("nope")
    with pytest.raises(DriverError):
        await driver.apply("nope", LampCommand(power=True))
    with pytest.raises(DriverError):
        await driver.connect("nope")
    with pytest.raises(DriverError):
        await driver.is_online("nope")


async def test_connect_disconnect(driver: FakeDriver) -> None:
    await driver.connect(DEV)
    assert DEV in driver.connected
    await driver.disconnect(DEV)
    assert DEV not in driver.connected


async def test_devices_are_independent() -> None:
    d = FakeDriver()
    d.register("a")
    d.register("b")
    await d.apply("a", LampCommand(power=True))
    assert (await d.get_state("b")).power is False


async def test_power_on_while_already_on_sends_nothing(driver: FakeDriver) -> None:
    await driver.apply(DEV, LampCommand(power=True))
    driver.sent.clear()
    state = await driver.apply(DEV, LampCommand(power=True))
    assert state.power is True
    assert driver.sent == []


async def test_repeated_power_on_is_idempotent(driver: FakeDriver) -> None:
    first = await driver.apply(DEV, LampCommand(power=True, brightness=25))
    sent_after_first = list(driver.sent)
    second = await driver.apply(DEV, LampCommand(power=True))
    assert second == first
    assert driver.sent == sent_after_first


async def test_power_off_while_already_off_sends_nothing(driver: FakeDriver) -> None:
    state = await driver.apply(DEV, LampCommand(power=False))
    assert state.power is False
    assert driver.sent == []


async def test_brightness_zero_with_color_temp_while_on_sends_only_power_off(
    driver: FakeDriver,
) -> None:
    await driver.apply(DEV, LampCommand(power=True, brightness=50))
    driver.sent.clear()
    state = await driver.apply(DEV, LampCommand(brightness=0, color_temp=75))
    assert state.power is False
    assert state.brightness == 50
    assert state.color_temp == 75
    assert driver.sent == [(DEV, {"power": False})]


def test_device_ids_in_registration_order() -> None:
    driver = FakeDriver()
    driver.register("b")
    driver.register("a")
    assert driver.device_ids() == ["b", "a"]
