"""Background reconnection of offline lamps (ADR-03, PRD 01 section 5).

`Reconnector` is a small supervisor that runs for the life of the app. For every
lamp the `StateStore` marks offline it reads the lamp again (through
`CommandService.reconnect`, so the read shares the per-device lock with
commands and is recorded with the same desired-value rule) and waits longer
after each failure: 1 s, 2 s, 4 s ... capped at 30 s (`backoff_delay`). A
success clears the lamp's schedule, so a later outage starts again at 1 s.

It only reads. It never sends commands and never touches a lamp the store
believes online. Recovery goes through `StateStore.record`, so listeners (the
SSE bridge: `lamp.online` and `lamp.updated`) fire on their own. Any exception
from the driver is logged and treated as a failed attempt.

Time is virtual and injectable: `run()` calls `sleep(tick)` and `step()` adds
`tick` to an internal clock, so tests drive it without real waits. The clock
counts idle ticks only; time spent inside an attempt (up to the driver's
retried timeout) is not counted, so real gaps can be slightly longer.

Logging: one INFO line when a lamp comes back, DEBUG for failed attempts, so a
lamp that stays offline (the `--fake` demo lamp) does not spam the log.
"""

import asyncio
import logging
from collections.abc import Awaitable, Callable

from smarthouse.state.commands import CommandService
from smarthouse.state.store import StateStore

logger = logging.getLogger(__name__)

DEFAULT_TICK = 1.0
BACKOFF_BASE = 1.0
BACKOFF_CAP = 30.0

Sleep = Callable[[float], Awaitable[None]]


def backoff_delay(attempt: int, *, base: float = BACKOFF_BASE, cap: float = BACKOFF_CAP) -> float:
    """Seconds to wait after `attempt` failed attempts: base * 2**attempt, at most `cap`."""
    if attempt < 0:
        raise ValueError("attempt must be >= 0")
    if attempt >= 64:  # 2**64 is far above any cap; avoid huge ints
        return cap
    return min(cap, base * 2**attempt)


class Reconnector:
    def __init__(
        self,
        store: StateStore,
        commands: CommandService,
        *,
        sleep: Sleep = asyncio.sleep,
        tick: float = DEFAULT_TICK,
        base: float = BACKOFF_BASE,
        cap: float = BACKOFF_CAP,
    ) -> None:
        self._store = store
        self._commands = commands
        self._sleep = sleep
        self._tick = tick
        self._base = base
        self._cap = cap
        self._now = 0.0
        self._failures: dict[str, int] = {}
        self._due: dict[str, float] = {}

    async def run(self) -> None:
        """Loop until cancelled (the app lifespan cancels it on shutdown)."""
        while True:
            await self._sleep(self._tick)
            await self.step()

    async def step(self) -> None:
        """Advance the clock one tick and try every offline lamp whose time came."""
        self._now += self._tick
        offline = {d for d, state in self._store.snapshot().items() if not state.online}
        for device_id in list(self._due):
            if device_id not in offline:  # came back some other way (a command)
                self._forget(device_id)
        for device_id in offline - self._due.keys():
            self._due[device_id] = self._now + backoff_delay(0, base=self._base, cap=self._cap)
        ready = [d for d in offline if self._due[d] <= self._now]
        await asyncio.gather(*(self._attempt(d) for d in ready))

    async def _attempt(self, device_id: str) -> None:
        try:
            recovered = await self._commands.reconnect(device_id)
        except Exception as exc:
            logger.debug("reconnect of %s failed unexpectedly: %r", device_id, exc)
            recovered = False
        if recovered:
            logger.info("lamp %s is back online", device_id)
            self._forget(device_id)
            return
        failures = self._failures.get(device_id, 0) + 1
        self._failures[device_id] = failures
        self._due[device_id] = self._now + backoff_delay(failures, base=self._base, cap=self._cap)
        logger.debug("lamp %s still offline (%d failed attempts)", device_id, failures)

    def _forget(self, device_id: str) -> None:
        self._due.pop(device_id, None)
        self._failures.pop(device_id, None)
