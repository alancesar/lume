import asyncio
import time
from typing import Any

import pytest

from smarthouse.drivers import (
    DeviceOfflineError,
    DriverError,
    InvalidCommandError,
    LampCommand,
    LampState,
    UnknownDeviceError,
)
from smarthouse.drivers.fake import FakeDriver
from smarthouse.drivers.resilient import ResilientDriver

pytestmark = pytest.mark.anyio

TIMEOUT = 0.01


class Counting(FakeDriver):
    """FakeDriver that counts calls and can raise a chosen error."""

    def __init__(self) -> None:
        super().__init__()
        self.calls: dict[str, int] = {}
        self.raises: Exception | None = None

    def _count(self, name: str) -> None:
        self.calls[name] = self.calls.get(name, 0) + 1
        if self.raises is not None:
            raise self.raises

    async def apply(self, device_id: str, command: LampCommand) -> LampState:
        self._count("apply")
        return await super().apply(device_id, command)

    async def get_state(self, device_id: str) -> LampState:
        self._count("get_state")
        return await super().get_state(device_id)


@pytest.fixture
def inner() -> Counting:
    driver = Counting()
    driver.register("dev-a")
    return driver


@pytest.fixture
def driver(inner: Counting) -> ResilientDriver:
    return ResilientDriver(inner, timeout=TIMEOUT)


async def test_timeout_then_retry_succeeds(driver: ResilientDriver, inner: Counting) -> None:
    inner.hang_next("dev-a", 1)
    state = await driver.apply("dev-a", LampCommand(power=True))
    assert state.power is True
    assert inner.calls["apply"] == 2


async def test_two_timeouts_become_device_offline(driver: ResilientDriver, inner: Counting) -> None:
    inner.hang_next("dev-a", 2)
    with pytest.raises(DeviceOfflineError):
        await driver.apply("dev-a", LampCommand(power=True))
    assert inner.calls["apply"] == 2


async def test_worst_case_is_two_attempts(driver: ResilientDriver, inner: Counting) -> None:
    inner.hang_next("dev-a", 50)
    started = time.monotonic()
    with pytest.raises(DeviceOfflineError):
        await driver.apply("dev-a", LampCommand(power=True))
    assert inner.calls["apply"] == 2  # 1 try + 1 retry, never more
    assert time.monotonic() - started < 2 * TIMEOUT + 1.0


async def test_get_state_and_connect_also_time_out_and_retry(
    driver: ResilientDriver, inner: Counting
) -> None:
    inner.hang_next("dev-a", 1)
    assert (await driver.get_state("dev-a")).online is True
    inner.hang_next("dev-a", 1)
    await driver.connect("dev-a")
    inner.hang_next("dev-a", 2)
    with pytest.raises(DeviceOfflineError):
        await driver.get_state("dev-a")


async def test_generic_driver_error_is_not_retried(
    driver: ResilientDriver, inner: Counting
) -> None:
    inner.raises = DriverError("boom")
    with pytest.raises(DriverError) as info:
        await driver.apply("dev-a", LampCommand(power=True))
    assert not isinstance(info.value, DeviceOfflineError)
    assert inner.calls["apply"] == 1


@pytest.mark.parametrize(
    "error", [DeviceOfflineError("x"), UnknownDeviceError("x"), InvalidCommandError("x")]
)
async def test_definitive_errors_are_not_retried(
    driver: ResilientDriver, inner: Counting, error: Exception
) -> None:
    inner.raises = error
    with pytest.raises(type(error)):
        await driver.apply("dev-a", LampCommand(power=True))
    assert inner.calls["apply"] == 1


async def test_cancellation_is_not_swallowed(driver: ResilientDriver, inner: Counting) -> None:
    inner.hang_next("dev-a", 50)
    slow = ResilientDriver(inner, timeout=30)
    task: asyncio.Task[Any] = asyncio.ensure_future(slow.get_state("dev-a"))
    await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert inner.calls["get_state"] == 1
