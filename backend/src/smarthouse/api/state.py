"""State route (PRD 01, section 6).

``GET /state`` joins the YAML config (rooms, lamps, order, names) with the
``StateStore`` cache. Missing or invalid config reuses the ``GET /config``
shapes: 404 ``{"detail": "config not found"}`` and 422 ``ConfigReport``.
"""

from typing import Annotated

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

from smarthouse.api.deps import ConfigReport, get_config_store, get_state_store, load_config
from smarthouse.config import Config, ConfigStore, Lamp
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
    # False also for a lamp never read since startup (capability unknown).
    supports_color: bool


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


def lamp_out(lamp: Lamp, state_store: StateStore) -> LampOut:
    s = _lamp_state(state_store, lamp.device)
    color = ColorOut(h=s.color.h, s=s.color.s) if s.color else None
    return LampOut(
        id=lamp.id,
        name=lamp.name,
        online=s.online,
        power=s.power,
        brightness=s.brightness,
        color_temp=s.color_temp,
        color=color,
        mode=s.mode,
        supports_color=s.supports_color,
    )


def build_state(config: Config, store: StateStore) -> StateOut:
    rooms = []
    for room in config.rooms:
        lamps = [lamp_out(lamp, store) for lamp in room.lamps]
        rooms.append(RoomOut(id=room.id, name=room.name, icon=room.icon, lamps=lamps))
    return StateOut(rooms=rooms)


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
    state_store: Annotated[StateStore, Depends(get_state_store)],
    config_store: Annotated[ConfigStore, Depends(get_config_store)],
) -> Response:
    config = load_config(config_store)
    if isinstance(config, Response):
        return config
    return JSONResponse(build_state(config, state_store).model_dump())
