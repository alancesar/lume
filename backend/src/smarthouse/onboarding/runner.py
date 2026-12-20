"""Run a blocking ``CloudClient`` call with a deadline, off the shared thread pool.

tinytuya calls ``requests`` without a timeout and offers no way to pass one or a
session, so a cloud that accepts the connection and never answers would block
forever. ``asyncio.wait_for`` around ``asyncio.to_thread`` would give the caller
its answer but leave the thread stuck in the default executor, which the device
repository also uses; enough stuck imports would starve every route.

So each fetch runs in its own daemon thread owned by this runner (a daemon so a
hung call never blocks process exit), and the caller waits at most ``timeout``
seconds (``CLOUD_TIMEOUT_SECONDS`` by default) before getting
``CloudUnavailableError`` (502). At most one fetch runs at a time: while a
thread is still alive, even one whose caller already timed out, a new fetch is
refused with ``CloudBusyError`` (503), so repeated imports cannot pile up
threads. The thread frees the slot when the call finally returns; a call that
never returns keeps it until the process restarts.
"""

import asyncio
import contextlib
import threading

from smarthouse.onboarding.cloud import (
    CloudBusyError,
    CloudClient,
    CloudCredentials,
    CloudDevice,
    CloudUnavailableError,
)

CLOUD_TIMEOUT_SECONDS = 20.0

_Outcome = tuple[list[CloudDevice] | None, BaseException | None]


class CloudImportRunner:
    def __init__(self, client: CloudClient, *, timeout: float = CLOUD_TIMEOUT_SECONDS) -> None:
        self.client = client
        self.timeout = timeout
        self._slot = threading.Lock()

    @property
    def busy(self) -> bool:
        return self._slot.locked()

    async def fetch(self, credentials: CloudCredentials) -> list[CloudDevice]:
        if not self._slot.acquire(blocking=False):
            raise CloudBusyError()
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
                self._slot.release()
            # The loop may be gone if the call outlived the app.
            with contextlib.suppress(RuntimeError):
                loop.call_soon_threadsafe(settle, outcome)

        try:
            threading.Thread(target=run, name="tuya-cloud-import", daemon=True).start()
        except BaseException:
            self._slot.release()
            raise
        try:
            return await asyncio.wait_for(future, self.timeout)
        except TimeoutError:
            raise CloudUnavailableError() from None
