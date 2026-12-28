import asyncio
from dataclasses import replace
from typing import Any

from smarthouse.drivers.models import (
    Color,
    DeviceOfflineError,
    DriverError,
    LampCommand,
    LampState,
    UnknownDeviceError,
)


class FakeDriver:
    """In-memory Driver for tests and `--fake` mode.

    `sent` records (device_id, payload) for every message that would reach the
    lamp, so tests can assert that adjust-while-off sends nothing.
    """

    def __init__(self) -> None:
        self._states: dict[str, LampState] = {}
        self._failures: dict[str, int] = {}
        self._hangs: dict[str, int] = {}
        self.sent: list[tuple[str, dict[str, Any]]] = []
        self.connected: set[str] = set()

    def register(
        self,
        device_id: str,
        *,
        online: bool = True,
        supports_color: bool = True,
        supports_color_temp: bool = True,
    ) -> None:
        """Add (or reset) a lamp; `supports_color=False` behaves like a Tuya type C bulb.

        With `supports_color_temp=False` too, like a filament bulb (category dsd).
        """
        self._states[device_id] = LampState(
            power=False,
            brightness=100,
            color_temp=50,
            color=None,
            mode="white",
            online=online,
            supports_color=supports_color,
            supports_color_temp=supports_color_temp,
        )

    def device_ids(self) -> list[str]:
        """Registered device ids, in registration order."""
        return list(self._states)

    def set_online(self, device_id: str, online: bool) -> None:
        self._states[device_id] = replace(self._get(device_id), online=online)

    def fail_next(self, device_id: str, n: int = 1) -> None:
        self._get(device_id)
        self._failures[device_id] = n

    def hang_next(self, device_id: str, n: int = 1) -> None:
        """Make the next `n` connect/get_state/apply calls never answer.

        Simulates a lamp that accepts the connection and then goes silent, so
        timeouts can be tested without real delays or sleeping.
        """
        self._get(device_id)
        self._hangs[device_id] = n

    async def _maybe_hang(self, device_id: str) -> None:
        remaining = self._hangs.get(device_id, 0)
        if remaining > 0:
            self._hangs[device_id] = remaining - 1
            await asyncio.Event().wait()

    def _get(self, device_id: str) -> LampState:
        try:
            return self._states[device_id]
        except KeyError:
            raise UnknownDeviceError(device_id) from None

    def _online_state(self, device_id: str) -> LampState:
        state = self._get(device_id)
        if not state.online:
            raise DeviceOfflineError(device_id)
        return state

    async def connect(self, device_id: str) -> None:
        self._get(device_id)
        await self._maybe_hang(device_id)
        self.connected.add(device_id)

    async def disconnect(self, device_id: str) -> None:
        self._get(device_id)
        self.connected.discard(device_id)

    async def is_online(self, device_id: str) -> bool:
        return self._get(device_id).online

    async def get_state(self, device_id: str) -> LampState:
        self._get(device_id)
        await self._maybe_hang(device_id)
        return self._online_state(device_id)

    async def apply(self, device_id: str, command: LampCommand) -> LampState:
        self._get(device_id)
        await self._maybe_hang(device_id)
        state = self._online_state(device_id)
        remaining = self._failures.get(device_id, 0)
        if remaining > 0:
            self._failures[device_id] = remaining - 1
            raise DriverError(f"injected failure for {device_id}")
        if command.color is not None and not state.supports_color:
            raise DriverError("lamp does not support colour")  # same as TinyTuyaDriver

        power = state.power
        if command.brightness == 0 or command.power is False:
            power = False
        elif command.power is True:
            power = True

        new = replace(
            state,
            power=power,
            brightness=command.brightness or state.brightness,
        )
        if command.color is not None:
            new = replace(new, color=command.color, mode="color")
        elif command.color_temp is not None:
            new = replace(new, color_temp=command.color_temp, color=None, mode="white")

        # Desired values are stored above; only talk to the lamp while it is
        # (or is becoming) on, or to switch it off.
        if power and not state.power:
            self._send(device_id, _full_payload(new))
        elif power and (payload := _changed_payload(new, command)):
            self._send(device_id, payload)
        elif state.power and not power:
            self._send(device_id, {"power": False})

        self._states[device_id] = new
        return new

    def _send(self, device_id: str, payload: dict[str, Any]) -> None:
        self.sent.append((device_id, payload))


def _color_payload(color: Color) -> dict[str, int]:
    return {"h": color.h, "s": color.s}


def _full_payload(state: LampState) -> dict[str, Any]:
    payload: dict[str, Any] = {"power": True, "brightness": state.brightness}
    if state.mode == "color" and state.color is not None:
        payload["color"] = _color_payload(state.color)
    elif state.supports_color_temp:
        payload["color_temp"] = state.color_temp
    return payload


def _changed_payload(state: LampState, command: LampCommand) -> dict[str, Any]:
    payload: dict[str, Any] = {}
    if command.brightness is not None:
        payload["brightness"] = command.brightness
    if command.color_temp is not None and state.supports_color_temp:
        payload["color_temp"] = command.color_temp
    if command.color is not None:
        payload["color"] = _color_payload(command.color)
    return payload
