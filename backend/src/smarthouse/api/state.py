"""State route (PRD 01, section 6; groups in PRD 02, section 5).

``GET /state`` joins the YAML config (rooms, lamps, order, names) with the
``StateStore`` cache. Missing or invalid config reuses the ``GET /config``
shapes: 404 ``{"detail": "config not found"}`` and 422 ``ConfigReport``.

``groups`` only says which lamps form each group; the state of a group is
computed by the client from its lamps (ADR-15).
"""

from typing import Annotated

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

from smarthouse.api.deps import ConfigReport, get_config_store, get_state_store, load_config
from smarthouse.config import Config, ConfigStore, Group, Lamp, Room
from smarthouse.drivers import Color, LampState, UnknownDeviceError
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
    # Both false also for a lamp never read since startup (capabilities unknown).
    supports_color: bool
    supports_color_temp: bool
    # Kept in white mode, unlike `color`; lost when the backend restarts (ADR-16).
    last_color: ColorOut | None


class GroupOut(BaseModel):
    id: str
    name: str
    lamps: list[str]


class RoomOut(BaseModel):
    id: str
    name: str
    icon: str | None
    lamps: list[LampOut]
    groups: list[GroupOut]


class StateOut(BaseModel):
    rooms: list[RoomOut]


def _lamp_state(store: StateStore, device: str) -> LampState:
    try:
        return store.get(device)
    except UnknownDeviceError:
        return OFFLINE_DEFAULT


def _color_out(color: Color | None) -> ColorOut | None:
    return ColorOut(h=color.h, s=color.s) if color else None


def lamp_out(lamp: Lamp, state_store: StateStore) -> LampOut:
    s = _lamp_state(state_store, lamp.device)
    return LampOut(
        id=lamp.id,
        name=lamp.name,
        online=s.online,
        power=s.power,
        brightness=s.brightness,
        color_temp=s.color_temp,
        color=_color_out(s.color),
        mode=s.mode,
        supports_color=s.supports_color,
        supports_color_temp=s.supports_color_temp,
        last_color=_color_out(state_store.last_color(lamp.device)),
    )


def group_out(group: Group) -> GroupOut:
    return GroupOut(id=group.id, name=group.name, lamps=list(group.lamps))


def room_out(room: Room, state_store: StateStore) -> RoomOut:
    return RoomOut(
        id=room.id,
        name=room.name,
        icon=room.icon,
        lamps=[lamp_out(lamp, state_store) for lamp in room.lamps],
        groups=[group_out(group) for group in room.groups],
    )


def build_state(config: Config, store: StateStore) -> StateOut:
    return StateOut(rooms=[room_out(room, store) for room in config.rooms])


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
