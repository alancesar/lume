"""Group command route (PRD 02, sections 5 and 6; ADR-14).

``POST /groups/{id}/command`` takes the body of ``POST /lamps/{id}/command``,
with the same validation (ADR-09), and sends it to every online lamp of the
group concurrently (see ``smarthouse.api.fanout``). Brightness, temperature and
color never turn a lamp on: the ones that are off only store the value. Which
way to toggle is the client's decision, as in the room route.

200 ``{"group": <group as in GET /state>, "lamps": [<lamps of the group after
the command, in the group's order>], "skipped_offline": [lamp ids],
"failed": [lamp ids]}``, when at least one lamp took the command.

Errors (nothing is sent in the first four):
- 404 ``{"detail": "config not found"}`` or ``{"detail": "group not found"}``.
- 422 is always a ``ConfigReport``: bad body, invalid stored config.
- 409 ``{"detail": "group has no online lamps"}``.
- 422 with ``path`` ``["color"]``: ``color`` while an online lamp of the group
  has no color, or ``["color_temp"]``: ``color_temp`` while one has neither
  temperature nor color. The group is refused as a whole, so its lamps never
  diverge.
- 409 ``{"detail": "group offline"}``: every attempted lamp turned out to be
  offline (they are now marked offline).
- 502 ``{"detail": "group command failed"}``: no lamp took the command and at
  least one failed for another reason.
- 503 when the app has no state store.

As in the room route, after a 409 ``group offline`` or a 502 the client should
refresh with ``GET /api/state``.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

from smarthouse.api.deps import (
    ConfigReport,
    get_config_store,
    get_state_store,
    load_config,
)
from smarthouse.api.fanout import command_lamps, online_lamps
from smarthouse.api.lamps import CommandIn, bad_command, parse_command
from smarthouse.api.state import GroupOut, LampOut, group_out, lamp_out
from smarthouse.config import Config, ConfigStore, Group, Lamp
from smarthouse.state import StateStore
from smarthouse.state.commands import CommandService


class GroupCommandOut(BaseModel):
    group: GroupOut
    lamps: list[LampOut]
    skipped_offline: list[str]
    failed: list[str]


def _find_group(config: Config, group_id: str) -> tuple[Group, list[Lamp]] | None:
    """The group and its lamps, in the group's order."""
    for room in config.rooms:
        for group in room.groups:
            if group.id == group_id:
                by_id = {lamp.id: lamp for lamp in room.lamps}
                return group, [by_id[lamp_id] for lamp_id in group.lamps]
    return None


router = APIRouter()


@router.post(
    "/groups/{group_id}/command",
    response_model=GroupCommandOut,
    responses={
        404: {"description": "No config file yet, or unknown group id"},
        409: {"description": "No online lamps, or every commanded lamp went offline"},
        422: {
            "model": ConfigReport,
            "description": "Invalid body, color or color_temp with an online lamp without it, "
            "or invalid stored config",
        },
        502: {"description": "No lamp succeeded and at least one driver failure"},
    },
)
async def post_group_command(
    group_id: str,
    body: CommandIn,
    request: Request,
    state_store: Annotated[StateStore, Depends(get_state_store)],
    config_store: Annotated[ConfigStore, Depends(get_config_store)],
) -> Response:
    config = load_config(config_store)
    if isinstance(config, Response):
        return config
    found = _find_group(config, group_id)
    if found is None:
        raise HTTPException(status_code=404, detail="group not found")
    group, lamps = found
    command = parse_command(body)
    if isinstance(command, Response):
        return command
    targets = online_lamps(lamps, state_store)
    if not targets:
        raise HTTPException(status_code=409, detail="group has no online lamps")
    if command.color is not None:
        without = [t.id for t in targets if not state_store.get(t.device).supports_color]
        if without:
            message = f"these lamps do not support color: {', '.join(without)}"
            return bad_command(message, ("color",))
    if command.color_temp is not None:
        without = [t.id for t in targets if not state_store.get(t.device).accepts_color_temp]
        if without:
            message = f"these lamps do not support color temperature: {', '.join(without)}"
            return bad_command(message, ("color_temp",))

    service: CommandService = request.app.state.command_service
    result = await command_lamps(service, lamps, targets, command)
    if not result.ok:
        if result.failed:
            raise HTTPException(status_code=502, detail="group command failed")
        raise HTTPException(status_code=409, detail="group offline")
    out = GroupCommandOut(
        group=group_out(group),
        lamps=[lamp_out(lamp, state_store) for lamp in lamps],
        skipped_offline=result.skipped_offline,
        failed=result.failed,
    )
    return JSONResponse(out.model_dump())
