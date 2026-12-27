"""Lamp command route (PRD 01, section 6; ADR-09).

``POST /lamps/{id}/command`` takes the lamp id from the YAML and answers with the
updated lamp in the shape of a lamp in ``GET /state``.

Errors:
- 404 ``{"detail": "config not found"}`` or ``{"detail": "lamp not found"}``.
- 422 is always a ``ConfigReport`` (the single 422 shape of ``/api``). A bad body
  gives one issue per error with ``path`` being the field (``["color", "h"]``)
  and ``message`` pydantic's text; ADR-09 and step errors
  (``InvalidCommandError``) give one issue with ``path`` ``[]`` and the error
  message. A ``color`` command to a lamp with ``supports_color: false``, on or
  off, gives one issue with ``path`` ``["color"]``, and a ``color_temp`` one to a
  lamp with neither temperature nor color, with ``["color_temp"]``. An invalid stored
  config gives the report of ``GET /state``.
- 409 ``{"detail": "lamp offline"}``: the lamp cannot be reached, including no
  answer after 3 s and one retry (at most about 6 s); it is marked offline, its
  desired values are kept and the background reconnect brings it back.
- 502 ``{"detail": "lamp command failed"}``: any other driver failure (including
  a stored brightness that is not a step; drivers must normalize). Desired values
  are kept; the store is resynced with the lamp after the failure (best effort),
  so a lamp that changed before failing is not left out of date.
- 503 when the app has no state store.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, StrictBool, StrictInt

from smarthouse.api.deps import (
    ConfigReport,
    get_config_store,
    get_state_store,
    load_config,
    report,
)
from smarthouse.api.state import LampOut, lamp_out
from smarthouse.config import ConfigIssue, ConfigStore
from smarthouse.drivers import (
    Color,
    DeviceOfflineError,
    DriverError,
    InvalidCommandError,
    LampCommand,
    UnknownDeviceError,
    UnsupportedCommandError,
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


def bad_command(message: str, path: tuple[str, ...] = ()) -> JSONResponse:
    return JSONResponse(report([ConfigIssue(path, message)], []).model_dump(), status_code=422)


def parse_command(body: CommandIn) -> LampCommand | Response:
    """The `LampCommand` of a request body, or the 422 to return (ADR-09)."""
    try:
        return LampCommand(
            power=body.power,
            brightness=body.brightness,
            color_temp=body.color_temp,
            color=Color(h=body.color.h, s=body.color.s) if body.color else None,
        )
    except InvalidCommandError as exc:
        return bad_command(str(exc))


router = APIRouter()


@router.post(
    "/lamps/{lamp_id}/command",
    response_model=LampOut,
    responses={
        404: {"description": "No config file yet, or unknown lamp id"},
        409: {"description": "The lamp is offline"},
        422: {
            "model": ConfigReport,
            "description": "Invalid body, color or color_temp on a lamp without it, "
            "or invalid stored config",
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
    command = parse_command(body)
    if isinstance(command, Response):
        return command
    service: CommandService = request.app.state.command_service
    try:
        await service.execute(lamp.device, command)
    except UnsupportedCommandError as exc:
        return bad_command(str(exc), (exc.field,))
    except (DeviceOfflineError, UnknownDeviceError):
        raise HTTPException(status_code=409, detail="lamp offline") from None
    except DriverError:
        raise HTTPException(status_code=502, detail="lamp command failed") from None
    return JSONResponse(lamp_out(lamp, state_store).model_dump())
