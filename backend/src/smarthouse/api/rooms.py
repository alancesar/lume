"""Room command route (PRD 01, sections 5 and 6; ADR-03, ADR-09, ADR-11).

``POST /rooms/{id}/command`` takes ``{"power": bool}`` (required, strict, no
other fields) and sends ``LampCommand(power=...)`` to every online lamp of the
room, concurrently, each through ``CommandService`` (same desired-value
semantics, per-device lock and cancellation safety as the lamp route). The
server runs the command it is given; the toggle decision ("turn all off if any
is on, else all on") belongs to the client, which reads it from ``GET /state``.

Online means what the store says before the command. Offline lamps are not
commanded and are listed in ``skipped_offline``. A lamp that turns out to be
offline while commanded is marked offline by the service and is listed there
too. Any other driver failure is listed in ``failed``. One lamp failing never
stops the others.

200 ``{"room": <room as in GET /state>, "skipped_offline": [lamp ids],
"failed": [lamp ids]}``. It is returned when at least one lamp was commanded
successfully; ``room`` holds the lamps after the command.

Errors (nothing is sent in the first three):
- 404 ``{"detail": "config not found"}`` or ``{"detail": "room not found"}``.
- 422 is always a ``ConfigReport`` (bad body, or an invalid stored config).
- 409 ``{"detail": "room has no lamps"}``.
- 409 ``{"detail": "room has no online lamps"}``: every lamp is offline.
- 409 ``{"detail": "room offline"}``: no lamp succeeded and every attempted
  lamp turned out to be offline (they are now marked offline).
- 502 ``{"detail": "room command failed"}``: no lamp succeeded and at least one
  failed with another driver error.
- 503 when the app has no state store.

On 502 and 409 ``room offline`` some lamps may have been marked offline (also
after a 3 s timeout and one retry), and failed lamps are resynced best effort
(see ``CommandService``); the client should still refresh with ``GET /api/state``. Any other exception from one lamp is
logged and counted as ``failed``.
"""

import asyncio
import logging
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, StrictBool

from smarthouse.api.deps import (
    ConfigReport,
    get_config_store,
    get_state_store,
    load_config,
)
from smarthouse.api.state import RoomOut, lamp_out
from smarthouse.config import ConfigStore, Lamp
from smarthouse.drivers import (
    DeviceOfflineError,
    DriverError,
    LampCommand,
    UnknownDeviceError,
)
from smarthouse.state import StateStore
from smarthouse.state.commands import CommandService

logger = logging.getLogger(__name__)


class RoomCommandIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    power: StrictBool


class RoomCommandOut(BaseModel):
    room: RoomOut
    skipped_offline: list[str]
    failed: list[str]


router = APIRouter()


@router.post(
    "/rooms/{room_id}/command",
    response_model=RoomCommandOut,
    responses={
        404: {"description": "No config file yet, or unknown room id"},
        409: {"description": "No lamps, no online lamps, or every commanded lamp went offline"},
        422: {"model": ConfigReport, "description": "Invalid body or invalid stored config"},
        502: {"description": "No lamp succeeded and at least one driver failure"},
    },
)
async def post_room_command(
    room_id: str,
    body: RoomCommandIn,
    request: Request,
    state_store: Annotated[StateStore, Depends(get_state_store)],
    config_store: Annotated[ConfigStore, Depends(get_config_store)],
) -> Response:
    config = load_config(config_store)
    if isinstance(config, Response):
        return config
    room = next((room for room in config.rooms if room.id == room_id), None)
    if room is None:
        raise HTTPException(status_code=404, detail="room not found")
    if not room.lamps:
        raise HTTPException(status_code=409, detail="room has no lamps")
    skipped = {lamp.id for lamp in room.lamps if not lamp_out(lamp, state_store).online}
    targets = [lamp for lamp in room.lamps if lamp.id not in skipped]
    if not targets:
        raise HTTPException(status_code=409, detail="room has no online lamps")

    service: CommandService = request.app.state.command_service
    command = LampCommand(power=body.power)

    async def run(lamp: Lamp) -> str:
        try:
            await service.execute(lamp.device, command)
        except (DeviceOfflineError, UnknownDeviceError):
            return "offline"
        except DriverError:
            return "failed"
        except Exception:  # one odd lamp must not hide the report of the others
            logger.exception("unexpected error commanding lamp %s", lamp.id)
            return "failed"
        return "ok"

    outcomes = await asyncio.gather(*(run(lamp) for lamp in targets))
    for lamp, outcome in zip(targets, outcomes, strict=True):
        if outcome == "offline":
            skipped.add(lamp.id)
    failed = [lamp.id for lamp, o in zip(targets, outcomes, strict=True) if o == "failed"]
    if "ok" not in outcomes:
        if failed:
            raise HTTPException(status_code=502, detail="room command failed")
        raise HTTPException(status_code=409, detail="room offline")
    out = RoomCommandOut(
        room=RoomOut(
            id=room.id,
            name=room.name,
            icon=room.icon,
            lamps=[lamp_out(lamp, state_store) for lamp in room.lamps],
        ),
        skipped_offline=[lamp.id for lamp in room.lamps if lamp.id in skipped],
        failed=failed,
    )
    return JSONResponse(out.model_dump())
