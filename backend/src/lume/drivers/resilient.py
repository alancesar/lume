"""Timeout and retry around any `Driver` (ADR-03, PRD 01 section 5).

`ResilientDriver` is a decorator: it implements the `Driver` protocol, so the
rest of the app (store, commands, supervisor) gets resilience by being handed
the wrapped driver and changes nothing else.

Rules:
- Every call to the inner driver is limited to `timeout` seconds (default 3).
- A timeout is retried `retries` times (default 1). It is safe: `apply` sets
  absolute values (idempotent), and reads and `connect` have no side effects.
- After the last timeout the lamp is considered unreachable and
  `DeviceOfflineError` is raised, so callers mark it offline (routes answer 409).
- Nothing else is retried. `DeviceOfflineError` already says "unreachable" (the
  driver knows it; trying again at once only delays the answer, and the
  background reconnect owns the slow recovery). `UnknownDeviceError`,
  `InvalidCommandError` and a generic `DriverError` (502) are definitive too.

Worst case for one call: `(retries + 1) * timeout`, that is 2 x 3 s = 6 s by
default. There is no pause between attempts. `disconnect` gets the timeout but
no retry (it is best-effort cleanup).
"""

import asyncio
import logging
from collections.abc import Awaitable, Callable
from typing import TypeVar

from lume.drivers.base import Driver
from lume.drivers.models import DeviceOfflineError, LampCommand, LampState

logger = logging.getLogger(__name__)

DEFAULT_TIMEOUT = 3.0
DEFAULT_RETRIES = 1

T = TypeVar("T")


class ResilientDriver:
    def __init__(
        self,
        inner: Driver,
        *,
        timeout: float = DEFAULT_TIMEOUT,
        retries: int = DEFAULT_RETRIES,
    ) -> None:
        self._inner = inner
        self._timeout = timeout
        self._retries = retries

    @property
    def worst_case_seconds(self) -> float:
        """Upper bound for one retried call: every attempt times out."""
        return (self._retries + 1) * self._timeout

    async def _call(
        self, device_id: str, op: str, call: Callable[[], Awaitable[T]], *, retries: int
    ) -> T:
        for attempt in range(retries + 1):
            try:
                async with asyncio.timeout(self._timeout):
                    return await call()
            except TimeoutError:
                if attempt == retries:
                    logger.debug(
                        "%s: %s timed out after %.1fs (%d attempts)",
                        device_id,
                        op,
                        self._timeout,
                        attempt + 1,
                    )
                    raise DeviceOfflineError(
                        f"{device_id} did not answer in {self._timeout}s ({attempt + 1} attempts)"
                    ) from None
                logger.debug(
                    "%s: %s timed out after %.1fs (attempt %d/%d); retrying",
                    device_id,
                    op,
                    self._timeout,
                    attempt + 1,
                    retries + 1,
                )
        raise AssertionError("unreachable")  # pragma: no cover

    async def connect(self, device_id: str) -> None:
        await self._call(
            device_id, "connect", lambda: self._inner.connect(device_id), retries=self._retries
        )

    async def disconnect(self, device_id: str) -> None:
        await self._call(
            device_id, "disconnect", lambda: self._inner.disconnect(device_id), retries=0
        )

    async def get_state(self, device_id: str) -> LampState:
        return await self._call(
            device_id, "get_state", lambda: self._inner.get_state(device_id), retries=self._retries
        )

    async def apply(self, device_id: str, command: LampCommand) -> LampState:
        return await self._call(
            device_id,
            "apply",
            lambda: self._inner.apply(device_id, command),
            retries=self._retries,
        )

    async def is_online(self, device_id: str) -> bool:
        return await self._call(
            device_id, "is_online", lambda: self._inner.is_online(device_id), retries=self._retries
        )
