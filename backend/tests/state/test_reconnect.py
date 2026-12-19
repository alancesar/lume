import asyncio
from typing import Any

import pytest

from smarthouse.drivers import DriverError, LampState
from smarthouse.drivers.fake import FakeDriver
from smarthouse.state import StateStore
from smarthouse.state.commands import CommandService
from smarthouse.state.reconnect import Reconnector, backoff_delay

pytestmark = pytest.mark.anyio


@pytest.mark.parametrize(
    ("attempt", "delay"),
    [(0, 1), (1, 2), (2, 4), (3, 8), (4, 16), (5, 30), (6, 30), (50, 30), (10_000, 30)],
)
def test_backoff_grows_then_caps(attempt: int, delay: float) -> None:
    assert backoff_delay(attempt) == delay


def test_backoff_base_and_cap_are_configurable() -> None:
    assert [backoff_delay(n, base=0.5, cap=3) for n in range(5)] == [0.5, 1, 2, 3, 3]


class Spy(FakeDriver):
    def __init__(self) -> None:
        super().__init__()
        self.reads: list[str] = []
        self.error: Exception | None = None

    async def get_state(self, device_id: str) -> LampState:
        self.reads.append(device_id)
        if self.error is not None:
            raise self.error
        return await super().get_state(device_id)


@pytest.fixture
def driver() -> Spy:
    spy = Spy()
    spy.register("on-1")
    spy.register("off-1", online=False)
    return spy


@pytest.fixture
async def store(driver: Spy) -> StateStore:
    s = StateStore(driver, lambda: driver.device_ids())
    await s.load()
    return s


def make(driver: Spy, store: StateStore) -> Reconnector:
    return Reconnector(store, CommandService(driver, store))


async def steps(rec: Reconnector, n: int) -> None:
    for _ in range(n):
        await rec.step()


async def test_offline_lamp_comes_back_online(driver: Spy, store: StateStore) -> None:
    rec = make(driver, store)
    driver.set_online("off-1", True)
    await steps(rec, 2)
    assert store.get("off-1").online is True


async def test_online_lamps_are_never_read(driver: Spy, store: StateStore) -> None:
    rec = make(driver, store)
    driver.reads.clear()
    await steps(rec, 40)
    assert "on-1" not in driver.reads


async def test_attempt_schedule_is_exponential_and_capped(driver: Spy, store: StateStore) -> None:
    rec = make(driver, store)
    driver.reads.clear()
    attempts: list[int] = []
    for step in range(1, 130):
        before = len(driver.reads)
        await rec.step()
        if len(driver.reads) > before:
            attempts.append(step)
    # seen offline at step 1; tries 1 s later, then waits 2, 4, 8, 16, 30, 30...
    assert attempts == [2, 4, 8, 16, 32, 62, 92, 122]


async def test_backoff_resets_after_success(driver: Spy, store: StateStore) -> None:
    rec = make(driver, store)
    await steps(rec, 10)  # a few failures, delays now long
    driver.set_online("off-1", True)
    await steps(rec, 10)  # recovers at the next due attempt
    assert store.get("off-1").online is True
    driver.set_online("off-1", False)
    store.mark_offline("off-1")
    driver.reads.clear()
    await steps(rec, 2)  # fresh schedule: first try one tick after being seen
    assert driver.reads == ["off-1"]


async def test_driver_exceptions_are_survived(driver: Spy, store: StateStore) -> None:
    rec = make(driver, store)
    driver.error = RuntimeError("library blew up")
    await steps(rec, 6)
    driver.error = DriverError("generic")
    await steps(rec, 6)
    driver.error = None
    driver.set_online("off-1", True)
    await steps(rec, 40)
    assert store.get("off-1").online is True


async def test_recovered_off_lamp_keeps_desired_values(driver: Spy, store: StateStore) -> None:
    store.record("off-1", LampState(False, 75, 25, None, "white", online=True))
    store.mark_offline("off-1")
    driver.set_online("off-1", True)  # fake reports brightness 100, power off
    await steps(make(driver, store), 3)
    state = store.get("off-1")
    assert state.online and not state.power
    assert (state.brightness, state.color_temp) == (75, 25)


async def test_recovery_notifies_store_listeners(driver: Spy, store: StateStore) -> None:
    seen: list[tuple[str, bool]] = []
    store.subscribe(lambda device, state: seen.append((device, state.online)))
    driver.set_online("off-1", True)
    await steps(make(driver, store), 3)
    assert seen == [("off-1", True)]


async def test_lamp_commanded_back_online_is_not_probed(driver: Spy, store: StateStore) -> None:
    rec = make(driver, store)
    await rec.step()
    driver.set_online("off-1", True)
    store.record("off-1", driver._states["off-1"])  # e.g. a user command brought it back
    driver.reads.clear()
    await steps(rec, 5)
    assert driver.reads == []


async def test_respects_the_command_lock(driver: Spy, store: StateStore) -> None:
    commands = CommandService(driver, store)
    rec = Reconnector(store, commands)
    driver.set_online("off-1", True)
    await rec.step()  # step 1: lamp seen offline
    driver.reads.clear()
    async with commands._lock("off-1"):  # a command is running on this lamp
        task = asyncio.ensure_future(rec.step())  # step 2: attempt is due
        for _ in range(5):
            await asyncio.sleep(0)
        assert driver.reads == []  # waiting for the lock, no racing read
        assert not store.get("off-1").online
    await task
    assert store.get("off-1").online


async def test_run_stops_cleanly_when_cancelled(driver: Spy, store: StateStore) -> None:
    gate: asyncio.Queue[None] = asyncio.Queue()

    async def sleep(_: float) -> None:
        await gate.get()

    rec = Reconnector(store, CommandService(driver, store), sleep=sleep)
    driver.set_online("off-1", True)
    task: asyncio.Task[Any] = asyncio.ensure_future(rec.run())
    gate.put_nowait(None)
    gate.put_nowait(None)
    for _ in range(50):
        await asyncio.sleep(0)
        if store.get("off-1").online:
            break
    assert store.get("off-1").online
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
