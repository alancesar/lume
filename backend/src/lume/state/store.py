"""In-memory cache of normalized lamp state (ADR-03).

Nothing is persisted: state lives while the backend runs. The store never
validates steps itself; `LampState`/`LampCommand` own that. Desired values
(brightness, color_temp, color) are kept while a lamp is off or offline.

The last color of each lamp is kept apart from its state (ADR-16): `color` is
None in white mode, and `last_color()` is what a client goes back to.
"""

import asyncio
import logging
from collections.abc import Callable, Sequence
from dataclasses import replace

from lume.drivers import Color, Driver, LampState, UnknownDeviceError

logger = logging.getLogger(__name__)

StateListener = Callable[[str, LampState], None]

# Placeholder for a lamp never read since startup. Its capabilities are unknown,
# so it advertises neither colour nor temperature; the first successful read sets the real value
# (and emits `lamp.updated`). A lamp read before keeps its last known value.
OFFLINE_DEFAULT = LampState(
    power=False,
    brightness=100,
    color_temp=50,
    color=None,
    mode="white",
    online=False,
    supports_color=False,
    supports_color_temp=False,
)


class StateStore:
    """Cached lamp state, built from `known_devices` and a `Driver`.

    The app fills it in its lifespan (`create_app`), so tests must use
    `with TestClient(app)`. Ids added or removed in `known_devices` after
    `load()` are not seen until `load()` or `load_new()` is called, except that
    `forget()` drops a removed one at once.
    """

    def __init__(self, driver: Driver, known_devices: Callable[[], Sequence[str]]) -> None:
        self._driver = driver
        self._known_devices = known_devices
        self._states: dict[str, LampState] = {}
        self._last_colors: dict[str, Color] = {}
        self._versions: dict[str, int] = {}
        self._listeners: list[StateListener] = []

    async def load(self) -> None:
        """(Re)sync with `known_devices` and read every lamp concurrently.

        Never raises because of a lamp: any failure reading one (offline,
        timeout, library error) stores it as `online=False`, keeping cached
        desired values. If the `known_devices` provider raises, the error is
        logged and the current ids are kept, so startup is not taken down.
        """
        await self._read(self._sync_ids())

    async def load_new(self) -> None:
        """Like `load()`, but reads only the ids not in the store yet.

        For use after adding devices: a lamp already known is not read again, so
        an unreachable one cannot delay the caller.
        """
        await self._read([i for i in self._sync_ids() if i not in self._states])

    def _sync_ids(self) -> list[str]:
        """The known ids, after dropping the states of the ones that are gone."""
        try:
            ids = list(self._known_devices())
        except Exception:
            logger.exception("known_devices provider failed; keeping current ids")
            ids = list(self._states)
        for stale in set(self._states) - set(ids):
            self.forget(stale)
        return ids

    async def _read(self, ids: Sequence[str]) -> None:
        await asyncio.gather(*(self._load_one(device_id) for device_id in ids))

    async def _load_one(self, device_id: str) -> None:
        version = self._versions.get(device_id, 0)
        state: LampState | None
        try:
            state = await self._driver.get_state(device_id)
        except Exception as exc:
            logger.warning("could not read %s (%s); marking offline", device_id, exc)
            state = None
        if self._versions.get(device_id, 0) != version:
            return  # record()/mark_offline() happened meanwhile; keep the newer data
        if state is None:
            last = self._states.get(device_id, OFFLINE_DEFAULT)
            self._set(device_id, replace(last, online=False))
        else:
            self._set(device_id, self._merge(device_id, state))

    def get(self, device_id: str) -> LampState:
        try:
            return self._states[device_id]
        except KeyError:
            raise UnknownDeviceError(device_id) from None

    def last_color(self, device_id: str) -> Color | None:
        """The last color the lamp had, also in white mode; None if never seen."""
        return self._last_colors.get(device_id)

    def snapshot(self) -> dict[str, LampState]:
        return dict(self._states)

    def record(self, device_id: str, state: LampState) -> None:
        """Store a state reported by the driver (e.g. the result of `apply`)."""
        self.get(device_id)
        self._bump(device_id)
        self._set(device_id, self._merge(device_id, state))

    def mark_offline(self, device_id: str) -> None:
        current = self.get(device_id)
        if current.online:
            logger.warning("lamp %s marked offline", device_id)
        self._bump(device_id)
        self._set(device_id, replace(current, online=False))

    def forget(self, device_id: str) -> None:
        """Drop a removed lamp; listeners get it as offline. Unknown ids are ignored.

        Bumps the version, so a read in flight does not bring the lamp back.
        """
        self._bump(device_id)
        self._last_colors.pop(device_id, None)
        if self._states.pop(device_id, None) is not None:
            self._notify(device_id, OFFLINE_DEFAULT)

    def subscribe(self, listener: StateListener) -> None:
        """Call `listener(device_id, state)` after every actual change.

        A listener that raises is logged and does not affect the others.
        """
        self._listeners.append(listener)

    def _bump(self, device_id: str) -> None:
        self._versions[device_id] = self._versions.get(device_id, 0) + 1

    def _merge(self, device_id: str, state: LampState) -> LampState:
        # A lamp reporting brightness 0 is off; keep the desired brightness.
        if state.brightness == 0:
            previous = self._states.get(device_id, OFFLINE_DEFAULT)
            return replace(state, brightness=previous.brightness)
        return state

    def _set(self, device_id: str, state: LampState) -> None:
        if self._states.get(device_id) == state:
            return
        self._states[device_id] = state
        if state.color is not None:
            self._last_colors[device_id] = state.color
        self._notify(device_id, state)

    def _notify(self, device_id: str, state: LampState) -> None:
        for listener in list(self._listeners):
            try:
                listener(device_id, state)
            except Exception:
                logger.exception("state listener failed for %s", device_id)
