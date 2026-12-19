"""State route (PRD 01, section 6).

``GET /state`` joins the YAML config (rooms, lamps, order, names) with the
``StateStore`` cache. Missing or invalid config reuses the ``GET /config``
shapes: 404 ``{"detail": "config not found"}`` and 422 ``ConfigReport``.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

from smarthouse.api.deps import ConfigReport, get_config_store, report
from smarthouse.config import (
    Config,
    ConfigDecodeError,
    ConfigIssue,
    ConfigSchemaError,
    ConfigStore,
    ConfigSyntaxError,
    parse_config,
    validate_config,
)
from smarthouse.drivers import LampState, UnknownDeviceError
from smarthouse.drivers.models import Mode
from smarthouse.state import OFFLINE_DEFAULT, StateStore


class ColorOut(BaseModel):
    h: int
    s: int


class LampOut(BaseModel):
    id: str
    name: str
    online: bool
    power: bool
    brightness: int
    color_temp: int
    color: ColorOut | None
    mode: Mode


class RoomOut(BaseModel):
    id: str
    name: str
    icon: str | None
    lamps: list[LampOut]


class StateOut(BaseModel):
    rooms: list[RoomOut]


def _lamp_state(store: StateStore, device: str) -> LampState:
    try:
        return store.get(device)
    except UnknownDeviceError:
        return OFFLINE_DEFAULT


def build_state(config: Config, store: StateStore) -> StateOut:
    rooms = []
    for room in config.rooms:
        lamps = []
        for lamp in room.lamps:
            s = _lamp_state(store, lamp.device)
            color = ColorOut(h=s.color.h, s=s.color.s) if s.color else None
            lamps.append(
                LampOut(
                    id=lamp.id,
                    name=lamp.name,
                    online=s.online,
                    power=s.power,
                    brightness=s.brightness,
                    color_temp=s.color_temp,
                    color=color,
                    mode=s.mode,
                )
            )
        rooms.append(RoomOut(id=room.id, name=room.name, icon=room.icon, lamps=lamps))
    return StateOut(rooms=rooms)


def _invalid(issue: ConfigIssue) -> JSONResponse:
    return JSONResponse(report([issue], []).model_dump(), status_code=422)


router = APIRouter()


@router.get(
    "/state",
    response_model=StateOut,
    responses={
        404: {"description": "No config file yet"},
        422: {"model": ConfigReport, "description": "The stored config is not valid"},
    },
)
def get_state(
    request: Request, config_store: Annotated[ConfigStore, Depends(get_config_store)]
) -> Response:
    state_store: StateStore | None = getattr(request.app.state, "state_store", None)
    if state_store is None:
        raise HTTPException(status_code=503, detail="state store unavailable")
    try:
        text = config_store.read_text()
        if text is None:
            raise HTTPException(status_code=404, detail="config not found")
        config = parse_config(text)
    except ConfigDecodeError as exc:
        return _invalid(ConfigIssue((), str(exc), exc.line, exc.column))
    except ConfigSyntaxError as exc:
        return _invalid(ConfigIssue((), exc.message, exc.line, exc.column))
    except ConfigSchemaError as exc:
        return JSONResponse(report(exc.issues, []).model_dump(), status_code=422)
    # Consistency rules (duplicate ids or devices) still apply, but a device the
    # store does not know is allowed and shown offline, so the known devices are
    # the ones the YAML itself uses and "unknown device" can never fire.
    used = [lamp.device for room in config.rooms for lamp in room.lamps]
    result = validate_config(text, used)
    if result.issues:
        return JSONResponse(report(result.issues, []).model_dump(), status_code=422)
    return JSONResponse(build_state(config, state_store).model_dump())
