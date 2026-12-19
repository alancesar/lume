"""Apply a `LampCommand` to one lamp, keeping the desired values (PRD 01, section 6).

Desired brightness, color_temp and color live in the `StateStore`. While a lamp
is off nothing is sent to it; the values are only stored. When a command turns
the lamp on, power, brightness and color_temp (or color) go together so it comes
up with the desired values. A lamp that is already on gets only the changed
fields. Step validation stays in `LampCommand` (ADR-09); nothing is duplicated here.

Commands to the same device run one at a time (a per-device lock), so the
read-modify-write on the store never interleaves. There are no timeouts or
retries here (Stage 2.7).
"""

import asyncio
from dataclasses import replace

from smarthouse.drivers import (
    Color,
    DeviceOfflineError,
    Driver,
    LampCommand,
    LampState,
    UnknownDeviceError,
)
from smarthouse.state.store import StateStore


class CommandService:
    def __init__(self, driver: Driver, store: StateStore) -> None:
        self._driver = driver
        self._store = store
        self._locks: dict[str, asyncio.Lock] = {}

    async def execute(self, device_id: str, command: LampCommand) -> LampState:
        """Apply `command` and return the stored state.

        Raises `UnknownDeviceError` or `DeviceOfflineError` when the lamp cannot
        be reached (the lamp is then marked offline in the store) and any other
        `DriverError` when the driver fails. On failure the stored desired values
        are left as they were.
        """
        lock = self._locks.setdefault(device_id, asyncio.Lock())
        async with lock:
            return await self._execute(device_id, command)

    async def _execute(self, device_id: str, command: LampCommand) -> LampState:
        current = self._store.get(device_id)  # UnknownDeviceError if not in the store
        try:
            if not current.online:
                # Power is unknown while offline: refresh instead of guessing.
                self._store.record(device_id, await self._driver.get_state(device_id))
                current = self._store.get(device_id)
            desired = _desired(current, command)
            if not desired.power and not current.power:
                reported = desired  # off before and after: store only, send nothing
            else:
                reported = await self._driver.apply(
                    device_id, _driver_command(current, desired, command)
                )
                if not reported.power:
                    reported = _with_desired(reported, desired)
        except (DeviceOfflineError, UnknownDeviceError):
            self._store.mark_offline(device_id)
            raise
        self._store.record(device_id, reported)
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
        color_temp=None if color else desired.color_temp,
    )
