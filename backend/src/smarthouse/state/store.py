"""In-memory cache of normalized lamp state (ADR-03).

Nothing is persisted: state lives while the backend runs. The store never
validates steps itself; `LampState`/`LampCommand` own that. Desired values
(brightness, color_temp, color) are kept while a lamp is off or offline.
"""

from collections.abc import Callable, Sequence
from dataclasses import replace

from smarthouse.drivers import (
    Driver,
    DriverError,
    LampState,
    UnknownDeviceError,
)

StateListener = Callable[[str, LampState], None]

_OFFLINE_DEFAULT = LampState(
    power=False, brightness=100, color_temp=50, color=None, mode="white", online=False
)


class StateStore:
    def __init__(self, driver: Driver, known_devices: Callable[[], Sequence[str]]) -> None:
        self._driver = driver
        self._known_devices = known_devices
        self._states: dict[str, LampState] = {}
        self._listeners: list[StateListener] = []

    async def load(self) -> None:
        """(Re)sync with `known_devices` and read each lamp once from the driver.

        A lamp that cannot be read (offline, unknown to the driver) is stored
        as `online=False`, keeping any previously cached desired values.
        """
        ids = list(self._known_devices())
        for stale in set(self._states) - set(ids):
            del self._states[stale]
        for device_id in ids:
            try:
                state = await self._driver.get_state(device_id)
            except DriverError:
                last = self._states.get(device_id, _OFFLINE_DEFAULT)
                self._set(device_id, replace(last, online=False))
            else:
                self._set(device_id, self._merge(device_id, state))

    def get(self, device_id: str) -> LampState:
        try:
            return self._states[device_id]
        except KeyError:
            raise UnknownDeviceError(device_id) from None

    def snapshot(self) -> dict[str, LampState]:
        return dict(self._states)

    def record(self, device_id: str, state: LampState) -> None:
        """Store a state reported by the driver (e.g. the result of `apply`)."""
        self.get(device_id)
        self._set(device_id, self._merge(device_id, state))

    def mark_offline(self, device_id: str) -> None:
        self._set(device_id, replace(self.get(device_id), online=False))

    def subscribe(self, listener: StateListener) -> None:
        """Call `listener(device_id, state)` after every actual change."""
        self._listeners.append(listener)

    def _merge(self, device_id: str, state: LampState) -> LampState:
        # A lamp reporting brightness 0 is off; keep the desired brightness.
        if state.brightness == 0:
            previous = self._states.get(device_id, _OFFLINE_DEFAULT)
            return replace(state, brightness=previous.brightness)
        return state

    def _set(self, device_id: str, state: LampState) -> None:
        if self._states.get(device_id) == state:
            return
        self._states[device_id] = state
        for listener in self._listeners:
            listener(device_id, state)
