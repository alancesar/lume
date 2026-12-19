"""State route (PRD 01, section 6).

``GET /state`` joins the YAML config (rooms, lamps, order, names) with the
``StateStore`` cache. Missing or invalid config reuses the ``GET /config``
shapes: 404 ``{"detail": "config not found"}`` and 422 ``ConfigReport``.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

from smarthouse.api.config import ConfigReport, _report, _store
from smarthouse.config import (
    Config,
    ConfigDecodeError,
    ConfigIssue,
    ConfigSchemaError,
    ConfigStore,
    ConfigSyntaxError,
    parse_config,
)
from smarthouse.drivers import LampState, UnknownDeviceError
from smarthouse.drivers.models import Mode
from smarthouse.state import StateStore

# Shown for a YAML lamp whose device the store does not know (same as StateStore's
# offline default).
_UNKNOWN = LampState(
    power=False, brightness=100, color_temp=50, color=None, mode="white", online=False
)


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
        return _UNKNOWN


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
    return JSONResponse(_report([issue], []).model_dump(), status_code=422)


router = APIRouter()


@router.get(
    "/state",
    response_model=StateOut,
    responses={
        404: {"description": "No config file yet"},
        422: {"model": ConfigReport, "description": "The stored config is not valid"},
    },
)
def get_state(request: Request, config_store: Annotated[ConfigStore, Depends(_store)]) -> Response:
    # Device ids are not checked against the known ones here: a lamp whose device
    # is unknown still shows up, as offline.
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
        return JSONResponse(_report(exc.issues, []).model_dump(), status_code=422)
    state_store: StateStore = request.app.state.state_store
    return JSONResponse(build_state(config, state_store).model_dump())
