"""``GET /api/events``: Server-Sent Events stream (ADR-03, PRD 01 section 6).

Wire format (standard SSE, UTF-8, one-line JSON in ``data:``)::

    retry: 3000
    : connected

    event: lamp.updated
    data: {"id":"ceiling","name":"Ceiling","online":true,"power":true,
           "brightness":50,"color_temp":50,"color":null,"mode":"white",
           "supports_color":true,"supports_color_temp":true,"last_color":null}

    event: lamp.online
    data: {"id":"ceiling","online":false}

    event: config.reloaded
    data: {"at":"2026-12-19T12:00:00+00:00"}

    event: resync
    data: {}

    : keep-alive

Events:

* ``lamp.updated``: every actual state change of a lamp that is in the YAML,
  with the lamp exactly as in ``GET /api/state`` (YAML lamp id, so a client can
  patch its cache directly).
* ``lamp.online``: additionally, only when ``online`` flips, sent just before the
  matching ``lamp.updated`` (which also carries the new ``online``). A device's
  first state seen by the bridge is not a flip.
* ``config.reloaded``: after a successful (valid and written) ``PUT /api/config``,
  never for 413 or 422; and after onboarding writes the initial YAML (never when
  a config already existed). It carries only a timestamp: no YAML, no secrets.
  Clients should refetch ``GET /api/state`` (rooms and lamps may have changed).
* ``resync``: the client was too slow and is about to be disconnected (see
  ``smarthouse.events``). It must refetch ``GET /api/state``.

There is no ``Last-Event-ID`` replay: on every (re)connect the client refetches
``GET /api/state``. Devices missing from the YAML, and a missing or invalid
config, produce no lamp events (the store listener never raises).
"""

import logging
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from fastapi.responses import Response, StreamingResponse

from smarthouse.api.deps import get_state_store, load_config
from smarthouse.api.state import lamp_out
from smarthouse.config import ConfigStore, Lamp
from smarthouse.drivers import LampState
from smarthouse.events import Event, EventBus, event_stream
from smarthouse.state import StateStore

logger = logging.getLogger(__name__)

SSE_HEADERS = {
    "Cache-Control": "no-cache",
    "X-Accel-Buffering": "no",
}


def _find_lamp(config_store: ConfigStore, device_id: str) -> Lamp | None:
    """The YAML lamp for `device_id`, or None (no config, invalid config, not in YAML)."""
    try:
        config = load_config(config_store)
    except Exception:  # e.g. the 404 HTTPException of a missing file, or an I/O error
        logger.debug("no usable config; skipping lamp event for %s", device_id)
        return None
    if isinstance(config, Response):
        return None
    for room in config.rooms:
        for lamp in room.lamps:
            if lamp.device == device_id:
                return lamp
    return None


def bridge_state_events(bus: EventBus, state_store: StateStore, config_store: ConfigStore) -> None:
    """Publish lamp events on `bus` for every change reported by `state_store`.

    The store calls its listeners synchronously on the event loop, so this uses
    plain `publish` (``put_nowait``). Nothing is resolved when no client is
    connected, so the config is not re-read for nobody.
    """
    online: dict[str, bool] = {}

    def on_change(device_id: str, state: LampState) -> None:
        previous = online.get(device_id)
        online[device_id] = state.online
        if bus.subscriber_count == 0:
            return
        lamp = _find_lamp(config_store, device_id)
        if lamp is None:
            return
        if previous is not None and previous != state.online:
            bus.publish(Event("lamp.online", {"id": lamp.id, "online": state.online}))
        bus.publish(Event("lamp.updated", lamp_out(lamp, state_store).model_dump()))

    state_store.subscribe(on_change)


router = APIRouter()


@router.get("/events", response_class=StreamingResponse)
async def get_events(
    request: Request,
    _: Annotated[StateStore, Depends(get_state_store)],
) -> StreamingResponse:
    bus: EventBus = request.app.state.event_bus
    keepalive: float = request.app.state.sse_keepalive
    return StreamingResponse(
        event_stream(bus, keepalive), media_type="text/event-stream", headers=SSE_HEADERS
    )
