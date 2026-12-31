"""Run a blocking ``CloudClient`` call with a deadline, off the shared thread pool.

tinytuya calls ``requests`` without a timeout and offers no way to pass one or a
session, so a cloud that accepts the connection and never answers would block
forever. ``asyncio.wait_for`` around ``asyncio.to_thread`` would give the caller
its answer but leave the thread stuck in the default executor, which the device
repository also uses; enough stuck imports would starve every route.

So each fetch runs in its own daemon thread owned by this runner (a daemon so a
hung call never blocks process exit), and the caller waits at most ``timeout``
seconds (``CLOUD_TIMEOUT_SECONDS`` by default) before getting
``CloudUnavailableError`` (502). One fetch holds the slot: while its thread is
alive, even if its caller already timed out, a new fetch is refused with
``CloudBusyError`` (503). The thread frees the slot when the call returns.

A call that never returns would keep the slot until a restart, so once it is
``abandon_after`` seconds old the next fetch takes the slot from it. A thread
cannot be killed, so abandoned ones are counted, and with ``max_abandoned`` of
them still alive new fetches are refused again, which bounds the threads to
``max_abandoned + 1``. Each one that ends makes room. This was chosen over a
timeout inside tinytuya because that would need patching its module, and a
``requests`` timeout is per read: an answer that trickles in would still hang.

The result of a call whose caller is gone (timed out or abandoned) is dropped.
"""

import asyncio
import contextlib
import logging
import threading
import time
from collections.abc import Callable

from lume.onboarding.cloud import (
    CloudBusyError,
    CloudClient,
    CloudCredentials,
    CloudDevice,
    CloudUnavailableError,
)

CLOUD_TIMEOUT_SECONDS = 20.0
CLOUD_ABANDON_SECONDS = 60.0  # age at which a hung call loses the slot
MAX_ABANDONED_CALLS = 3

logger = logging.getLogger(__name__)

_Outcome = tuple[list[CloudDevice] | None, BaseException | None]


class _Call:
    """One cloud call; compared by identity."""

    def __init__(self, started: float) -> None:
        self.started = started


class CloudImportRunner:
    def __init__(
        self,
        client: CloudClient,
        *,
        timeout: float = CLOUD_TIMEOUT_SECONDS,
        abandon_after: float = CLOUD_ABANDON_SECONDS,
        max_abandoned: int = MAX_ABANDONED_CALLS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if abandon_after < timeout:
            raise ValueError("abandon_after must not be shorter than timeout")
        self.client = client
        self.timeout = timeout
        self.abandon_after = abandon_after
        self.max_abandoned = max_abandoned
        self._clock = clock
        self._lock = threading.Lock()  # guards the two fields below
        self._current: _Call | None = None
        self._abandoned: set[_Call] = set()

    @property
    def busy(self) -> bool:
        """Whether a call holds the slot (it may be old enough to be abandoned)."""
        with self._lock:
            return self._current is not None

    @property
    def abandoned(self) -> int:
        """How many abandoned calls are still running."""
        with self._lock:
            return len(self._abandoned)

    def _acquire(self) -> _Call:
        with self._lock:
            now = self._clock()
            hung = self._current
            if hung is not None:
                if now - hung.started < self.abandon_after:
                    raise CloudBusyError()
                if len(self._abandoned) >= self.max_abandoned:
                    logger.warning(
                        "%d cloud calls never returned; imports are refused until one ends"
                        " or the app restarts",
                        len(self._abandoned) + 1,
                    )
                    raise CloudBusyError()
                self._abandoned.add(hung)
                logger.warning("gave up on a cloud call that never returned")
            self._current = _Call(now)
            return self._current

    def _release(self, call: _Call) -> None:
        with self._lock:
            if self._current is call:
                self._current = None
            self._abandoned.discard(call)

    async def fetch(self, credentials: CloudCredentials) -> list[CloudDevice]:
        call = self._acquire()
        loop = asyncio.get_running_loop()
        future: asyncio.Future[list[CloudDevice]] = loop.create_future()

        def settle(outcome: _Outcome) -> None:
            if future.done():  # the caller timed out
                return
            devices, error = outcome
            if error is not None:
                future.set_exception(error)
            else:
                future.set_result(devices or [])

        def run() -> None:
            outcome: _Outcome
            try:
                outcome = (self.client.fetch_devices(credentials), None)
            except BaseException as exc:  # handed to the caller, not lost in the thread
                outcome = (None, exc)
            finally:
                self._release(call)
            # The loop may be gone if the call outlived the app.
            with contextlib.suppress(RuntimeError):
                loop.call_soon_threadsafe(settle, outcome)

        try:
            threading.Thread(target=run, name="tuya-cloud-import", daemon=True).start()
        except BaseException:
            self._release(call)
            raise
        try:
            return await asyncio.wait_for(future, self.timeout)
        except TimeoutError:
            logger.warning("Tuya Cloud call timed out after %.1fs", self.timeout)
            raise CloudUnavailableError() from None
