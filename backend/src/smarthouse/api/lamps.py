"""Lamp command route (PRD 01, section 6; ADR-09).

``POST /lamps/{id}/command`` takes the lamp id from the YAML and answers with the
updated lamp in the shape of a lamp in ``GET /state``.

Errors:
- 404 ``{"detail": "config not found"}`` or ``{"detail": "lamp not found"}``.
- 422 for a bad body, in FastAPI's own shape
  ``{"detail": [{"loc": [...], "msg": "...", "type": "..."}]}``. Wrong types,
  unknown fields and ADR-09 / step errors (``InvalidCommandError``, type
  ``invalid_command``) all use it. An invalid stored config answers 422 with the
  ``ConfigReport`` of ``GET /state``.
- 409 ``{"detail": "lamp offline"}``: the lamp cannot be reached; it is marked
  offline and its desired values are kept.
- 502 ``{"detail": "lamp command failed"}``: any other driver failure (including
  a stored brightness that is not a step; drivers must normalize). Desired values
  are kept, but the store is not strictly untouched: the offline probe may have
  refreshed it first, and a lamp that changed before failing is not detected
  (known limitation, #25/TinyTuya).
- 503 when the app has no state store.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, StrictBool, StrictInt

from smarthouse.api.deps import ConfigReport, get_config_store, get_state_store, load_config
from smarthouse.api.state import LampOut, lamp_out
from smarthouse.config import ConfigStore
from smarthouse.drivers import (
    Color,
    DeviceOfflineError,
    DriverError,
    InvalidCommandError,
    LampCommand,
    UnknownDeviceError,
)
from smarthouse.state import StateStore
from smarthouse.state.commands import CommandService


class ColorIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    h: StrictInt
    s: StrictInt


class CommandIn(BaseModel):
    """Types only; the allowed steps and ranges belong to `LampCommand`."""

    model_config = ConfigDict(extra="forbid")

    power: StrictBool | None = None
    brightness: StrictInt | None = None
    color_temp: StrictInt | None = None
    color: ColorIn | None = None


def _bad_command(message: str) -> JSONResponse:
    detail = [{"loc": ["body"], "msg": message, "type": "invalid_command"}]
    return JSONResponse({"detail": detail}, status_code=422)


router = APIRouter()


@router.post(
    "/lamps/{lamp_id}/command",
    response_model=LampOut,
    responses={
        404: {"description": "No config file yet, or unknown lamp id"},
        409: {"description": "The lamp is offline"},
        422: {
            "model": ConfigReport,
            "description": (
                "Union: a bad body answers FastAPI's `{detail: [{loc, msg, type}]}`; "
                "an invalid stored config answers a ConfigReport (the model shown)"
            ),
        },
        502: {"description": "The driver failed"},
    },
)
async def post_lamp_command(
    lamp_id: str,
    body: CommandIn,
    request: Request,
    state_store: Annotated[StateStore, Depends(get_state_store)],
    config_store: Annotated[ConfigStore, Depends(get_config_store)],
) -> Response:
    config = load_config(config_store)
    if isinstance(config, Response):
        return config
    lamp = next((lamp for room in config.rooms for lamp in room.lamps if lamp.id == lamp_id), None)
    if lamp is None:
        raise HTTPException(status_code=404, detail="lamp not found")
    try:
        command = LampCommand(
            power=body.power,
            brightness=body.brightness,
            color_temp=body.color_temp,
            color=Color(h=body.color.h, s=body.color.s) if body.color else None,
        )
    except InvalidCommandError as exc:
        return _bad_command(str(exc))
    service: CommandService = request.app.state.command_service
    try:
        await service.execute(lamp.device, command)
    except (DeviceOfflineError, UnknownDeviceError):
        raise HTTPException(status_code=409, detail="lamp offline") from None
    except DriverError:
        raise HTTPException(status_code=502, detail="lamp command failed") from None
    return JSONResponse(lamp_out(lamp, state_store).model_dump())
