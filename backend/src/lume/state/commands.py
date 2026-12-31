"""Apply a `LampCommand` to one lamp, keeping the desired values (PRD 01, section 6).

Desired brightness, color_temp and color live in the `StateStore`. While a lamp
is off nothing is sent to it; the values are only stored. When a command turns
the lamp on, power, brightness and color_temp (or color) go together so it comes
up with the desired values; a brightness-only lamp gets no color_temp. A lamp that
is already on gets only the changed fields. Step validation stays in `LampCommand`
(ADR-09); nothing is duplicated here.

A color command to a lamp without color, or a color_temp command to one with
neither temperature nor color (`LampState.accepts_color_temp`), is refused here,
before anything is stored or sent, so the answer is the same whether the lamp is
on or off. An offline lamp is read first: until then the store does not know what
it supports.

Commands to the same device run one at a time (a per-device lock), so the
read-modify-write on the store never interleaves. The background reconnect
(`Reconnector`) takes the same lock through `reconnect`. Timeouts and retries
are not here: the `Driver` given to this service is expected to be a
`ResilientDriver` (3 s timeout, 1 retry, then `DeviceOfflineError`).

Cancellation: the locked read-apply-record step runs as its own task behind
`asyncio.shield`, so a cancelled caller (client disconnect, shutdown) neither
abandons the store half-updated nor releases the lock early.

Drift after a failed command: when `apply` fails with a generic `DriverError`
the real lamp may have changed anyway (a lost reply). The service then does a
best-effort resync (one `get_state`, recorded like the offline probe, failure
ignored) so the store stops drifting; the error still reaches the caller
unchanged (502). When `apply` ends in `DeviceOfflineError` (including a final
timeout) the lamp is marked offline and no resync is tried (it would just time
out again); the `Reconnector` reads the real state when the lamp answers again.

Known limitation: drivers must normalize what they report to the allowed steps. A stored
  brightness that is not a step cannot be turned into a `LampCommand`; that is
  reported as a `DriverError` (502) and logged, never as a 500.
"""

import asyncio
import logging
from dataclasses import replace

from lume.drivers import (
    Color,
    DeviceOfflineError,
    Driver,
    DriverError,
    InvalidCommandError,
    LampCommand,
    LampState,
    UnknownDeviceError,
    UnsupportedCommandError,
)
from lume.state.store import StateStore

logger = logging.getLogger(__name__)


class CommandService:
    def __init__(self, driver: Driver, store: StateStore) -> None:
        self._driver = driver
        self._store = store
        self._locks: dict[str, asyncio.Lock] = {}
        self._tasks: set[asyncio.Task[LampState]] = set()

    async def execute(self, device_id: str, command: LampCommand) -> LampState:
        """Apply `command` and return the stored state.

        Raises `UnknownDeviceError` or `DeviceOfflineError` when the lamp cannot
        be reached (the lamp is then marked offline in the store) and any other
        `DriverError` when the driver fails, or `UnsupportedCommandError` for a
        color or color_temp command to a lamp without it. Desired values are never changed on
        failure, but the store is not strictly untouched: the offline probe
        records the refreshed driver state (online) before the apply, and after
        a generic `DriverError` the store is resynced with the lamp (see module
        docstring).
        """
        task = asyncio.ensure_future(self._locked(device_id, command))
        self._tasks.add(task)
        task.add_done_callback(self._done)
        return await asyncio.shield(task)

    def _done(self, task: "asyncio.Task[LampState]") -> None:
        self._tasks.discard(task)
        if not task.cancelled():
            task.exception()  # mark retrieved when the caller was cancelled

    async def reconnect(self, device_id: str) -> bool:
        """Read an offline lamp again and record it; True when it answered.

        Used by the `Reconnector`. Runs under the per-device lock. Does nothing
        (True) when the store already has the lamp online, and never marks
        anything offline: any driver failure just returns False.
        """
        async with self._lock(device_id):
            if self._store.get(device_id).online:
                return True
            try:
                await self._refresh(device_id)
            except DriverError:
                return False
            return True

    def _lock(self, device_id: str) -> asyncio.Lock:
        return self._locks.setdefault(device_id, asyncio.Lock())

    async def _refresh(self, device_id: str) -> None:
        """Read the lamp and record it; an off lamp keeps the stored desired values."""
        probed = await self._driver.get_state(device_id)
        if not probed.power:  # an off lamp does not hold the desired values
            probed = _with_desired(probed, self._store.get(device_id))
        self._store.record(device_id, probed)

    async def _resync(self, device_id: str) -> None:
        """Best effort after a failed command: any failure here is ignored."""
        try:
            await self._refresh(device_id)
        except Exception as exc:
            logger.debug("resync of %s after a failed command failed: %r", device_id, exc)

    async def _locked(self, device_id: str, command: LampCommand) -> LampState:
        async with self._lock(device_id):
            return await self._execute(device_id, command)

    async def _execute(self, device_id: str, command: LampCommand) -> LampState:
        current = self._store.get(device_id)  # UnknownDeviceError if not in the store
        try:
            if not current.online:
                # Power is unknown while offline: refresh instead of guessing.
                try:
                    await self._refresh(device_id)
                except (DeviceOfflineError, UnknownDeviceError):
                    raise
                except DriverError as exc:
                    logger.warning(
                        "command for %s failed while probing offline lamp: %s", device_id, exc
                    )
                    raise
                current = self._store.get(device_id)
            if command.color is not None and not current.supports_color:
                raise UnsupportedCommandError("this lamp does not support color", "color")
            if command.color_temp is not None and not current.accepts_color_temp:
                raise UnsupportedCommandError(
                    "this lamp does not support color temperature", "color_temp"
                )
            desired = _desired(current, command)
            if not desired.power and not current.power:
                reported = desired  # off before and after: store only, send nothing
            else:
                try:
                    to_send = _driver_command(current, desired, command)
                except InvalidCommandError as exc:
                    logger.error(
                        "cannot command %s: stored state is not a valid step (brightness=%r): %s",
                        device_id,
                        desired.brightness,
                        exc,
                    )
                    raise DriverError(f"stored state of {device_id} is not valid") from exc
                try:
                    reported = await self._driver.apply(device_id, to_send)
                except (DeviceOfflineError, UnknownDeviceError):
                    raise
                except DriverError as exc:
                    logger.warning("command for %s failed: %s", device_id, exc)
                    await self._resync(device_id)
                    raise
                if not reported.power:
                    reported = _with_desired(reported, desired)
        except (DeviceOfflineError, UnknownDeviceError) as exc:
            logger.warning("command for %s failed: %s", device_id, exc)
            self._store.mark_offline(device_id)
            raise
        self._store.record(device_id, reported)
        logger.debug("command applied to %s", device_id)
        return self._store.get(device_id)


def _desired(current: LampState, command: LampCommand) -> LampState:
    """The state the lamp should have after `command`, desired values included."""
    power = current.power
    if command.power is not None:
        power = command.power
    if command.brightness == 0:
        power = False
    desired = replace(current, power=power)
    if command.brightness:  # 0 keeps the last step
        desired = replace(desired, brightness=command.brightness)
    if command.color is not None:
        desired = replace(desired, color=command.color, mode="color")
    elif command.color_temp is not None:
        desired = replace(desired, color_temp=command.color_temp, color=None, mode="white")
    return desired


def _with_desired(reported: LampState, desired: LampState) -> LampState:
    return replace(
        reported,
        brightness=desired.brightness,
        color_temp=desired.color_temp,
        color=desired.color,
        mode=desired.mode,
    )


def _driver_command(current: LampState, desired: LampState, command: LampCommand) -> LampCommand:
    if not desired.power:
        return LampCommand(power=False)
    if current.power:
        # Already on: send only what the caller changed (a bare power=true is a no-op).
        return command
    color: Color | None = desired.color if desired.mode == "color" else None
    return LampCommand(
        power=True,
        brightness=desired.brightness,
        color=color,
        color_temp=desired.color_temp if color is None and desired.accepts_color_temp else None,
    )
