from dataclasses import replace

import pytest

from smarthouse.drivers import DeviceOfflineError, DriverError, LampCommand, LampState
from smarthouse.drivers.fake import FakeDriver
from smarthouse.drivers.resilient import ResilientDriver
from smarthouse.state import StateStore
from smarthouse.state.commands import CommandService

pytestmark = pytest.mark.anyio


class PartialWrite(FakeDriver):
    """The lamp changes, then the driver reports a failure (a lost reply)."""

    async def apply(self, device_id: str, command: LampCommand) -> LampState:
        state = await super().apply(device_id, command)
        raise DriverError(f"reply lost for {device_id}: {state}")


@pytest.fixture
async def setup() -> tuple[PartialWrite, StateStore, CommandService]:
    driver = PartialWrite()
    driver.register("dev-a")
    store = StateStore(driver, lambda: driver.device_ids())
    await store.load()
    return driver, store, CommandService(ResilientDriver(driver, timeout=0.01), store)


async def test_generic_failure_resyncs_the_store(
    setup: tuple[PartialWrite, StateStore, CommandService],
) -> None:
    driver, store, service = setup
    with pytest.raises(DriverError) as info:
        await service.execute("dev-a", LampCommand(power=True, brightness=50))
    assert not isinstance(info.value, DeviceOfflineError)
    assert driver._states["dev-a"].power is True  # the lamp did change
    assert store.get("dev-a") == driver._states["dev-a"]  # and the store followed


async def test_failed_resync_is_ignored_and_error_unchanged(
    setup: tuple[PartialWrite, StateStore, CommandService],
) -> None:
    driver, store, service = setup
    before = store.get("dev-a")
    original_get = driver.get_state

    async def broken(device_id: str) -> LampState:
        raise RuntimeError("read failed")

    driver.get_state = broken  # type: ignore[method-assign]
    with pytest.raises(DriverError) as info:
        await service.execute("dev-a", LampCommand(power=True))
    driver.get_state = original_get  # type: ignore[method-assign]
    assert str(info.value).startswith("reply lost")
    assert store.get("dev-a") == replace(before)


async def test_off_lamp_resync_keeps_desired_values(
    setup: tuple[PartialWrite, StateStore, CommandService],
) -> None:
    driver, store, service = setup
    with pytest.raises(DriverError):
        await service.execute("dev-a", LampCommand(power=True, brightness=75))
    with pytest.raises(DriverError):
        await service.execute("dev-a", LampCommand(power=False))
    state = store.get("dev-a")
    assert state.power is False
    assert state.brightness == 75  # desired value survives the resync
