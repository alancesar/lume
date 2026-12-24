"""`CloudImportRunner`: a cloud call that never returns must not block imports forever."""

import asyncio
import threading
import time
from collections.abc import Callable, Iterator

import pytest
from pydantic import SecretStr

from smarthouse.onboarding import (
    CloudBusyError,
    CloudCredentials,
    CloudDevice,
    CloudImportRunner,
    CloudUnavailableError,
)

CREDS = CloudCredentials(access_id=SecretStr("id"), secret=SecretStr("secret"), region="eu")
TIMEOUT = 0.02


def device(device_id: str) -> CloudDevice:
    return CloudDevice(id=device_id, name=device_id, local_key="k", category="dj", sub=False)


class HangingCloud:
    """Call N hangs until `gates[N]` is set, unless `hang` is off."""

    def __init__(self) -> None:
        self.hang = True
        self.gates: list[threading.Event] = []

    def fetch_devices(self, credentials: CloudCredentials) -> list[CloudDevice]:
        gate = threading.Event()
        number = len(self.gates)
        self.gates.append(gate)
        if self.hang:
            gate.wait(timeout=10)
        return [device(f"call-{number}")]


@pytest.fixture
def cloud() -> Iterator[HangingCloud]:
    cloud = HangingCloud()
    yield cloud
    for gate in cloud.gates:
        gate.set()


class Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clock() -> Clock:
    return Clock()


def make_runner(cloud: HangingCloud, clock: Clock, *, max_abandoned: int = 2) -> CloudImportRunner:
    return CloudImportRunner(
        cloud, timeout=TIMEOUT, abandon_after=60, max_abandoned=max_abandoned, clock=clock
    )


def hang_once(runner: CloudImportRunner) -> None:
    with pytest.raises(CloudUnavailableError):
        asyncio.run(runner.fetch(CREDS))


def wait_for(condition: Callable[[], bool]) -> None:
    deadline = time.monotonic() + 5
    while not condition() and time.monotonic() < deadline:
        time.sleep(0.005)
    assert condition()


def test_a_hung_call_keeps_the_slot_only_until_the_grace_period(
    cloud: HangingCloud, clock: Clock
) -> None:
    runner = make_runner(cloud, clock)
    hang_once(runner)
    clock.now = 59.9
    with pytest.raises(CloudBusyError):
        asyncio.run(runner.fetch(CREDS))
    assert len(cloud.gates) == 1

    clock.now = 60
    cloud.hang = False
    assert asyncio.run(runner.fetch(CREDS)) == [device("call-1")]
    assert runner.abandoned == 1


def test_past_the_cap_new_imports_are_refused_until_a_hung_call_ends(
    cloud: HangingCloud, clock: Clock, caplog: pytest.LogCaptureFixture
) -> None:
    runner = make_runner(cloud, clock, max_abandoned=2)
    for n in range(3):  # two abandoned and one holding the slot
        clock.now = n * 60
        hang_once(runner)
    clock.now = 10_000
    with pytest.raises(CloudBusyError):
        asyncio.run(runner.fetch(CREDS))
    assert len(cloud.gates) == 3 and runner.abandoned == 2
    assert caplog.text.count("gave up on a cloud call") == 2
    assert "restart" in caplog.text

    cloud.gates[0].set()
    wait_for(lambda: runner.abandoned == 1)
    cloud.hang = False
    assert asyncio.run(runner.fetch(CREDS)) == [device("call-3")]


def test_an_abandoned_call_that_ends_does_not_free_the_slot_of_a_newer_one(
    cloud: HangingCloud, clock: Clock
) -> None:
    runner = make_runner(cloud, clock)
    hang_once(runner)
    clock.now = 60
    hang_once(runner)
    cloud.gates[0].set()
    wait_for(lambda: runner.abandoned == 0)
    assert runner.busy
    with pytest.raises(CloudBusyError):
        asyncio.run(runner.fetch(CREDS))


def test_the_late_result_of_an_abandoned_call_never_reaches_a_newer_one(
    cloud: HangingCloud, clock: Clock
) -> None:
    runner = CloudImportRunner(cloud, timeout=5, abandon_after=60, clock=clock)

    async def scenario() -> list[CloudDevice]:
        first = asyncio.create_task(runner.fetch(CREDS))
        while len(cloud.gates) < 1:
            await asyncio.sleep(0.005)
        first.cancel()  # the client went away; the thread still hangs
        clock.now = 60
        second = asyncio.create_task(runner.fetch(CREDS))
        while len(cloud.gates) < 2:
            await asyncio.sleep(0.005)
        cloud.gates[0].set()
        while runner.abandoned:
            await asyncio.sleep(0.005)
        assert not second.done()
        cloud.gates[1].set()
        return await second

    assert asyncio.run(scenario()) == [device("call-1")]
    wait_for(lambda: not runner.busy)


def test_a_call_that_ends_frees_the_slot_at_once(cloud: HangingCloud, clock: Clock) -> None:
    runner = make_runner(cloud, clock)
    cloud.hang = False
    for n in range(2):
        assert asyncio.run(runner.fetch(CREDS)) == [device(f"call-{n}")]
        assert not runner.busy
