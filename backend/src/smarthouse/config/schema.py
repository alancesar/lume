"""Pydantic schema of the YAML config (PRD 01, section 4).

Only per-field shape is checked here. Cross-entity rules (unknown device,
duplicate ids or lamps) live in the consistency layer.
"""

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

Slug = Annotated[str, StringConstraints(pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$")]
NonEmptyStr = Annotated[str, StringConstraints(min_length=1)]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Lamp(_Strict):
    id: Slug
    name: NonEmptyStr
    device: NonEmptyStr


class Room(_Strict):
    id: Slug
    name: NonEmptyStr
    icon: str | None = None
    lamps: list[Lamp] = Field(default_factory=list)


class Config(_Strict):
    rooms: list[Room]
