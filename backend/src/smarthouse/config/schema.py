"""Pydantic schema of the YAML config (PRD 01, section 4; groups in PRD 02, section 4).

Only per-field shape is checked here. Cross-entity rules (unknown device,
duplicate ids or lamps, group references) live in the consistency layer.
"""

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

Slug = Annotated[str, StringConstraints(pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$")]
# Surrounding whitespace is stripped, so a blank value is rejected and a device
# id with a stray space still matches the known id.
NonEmptyStr = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Lamp(_Strict):
    id: Slug
    name: NonEmptyStr
    device: NonEmptyStr


class Group(_Strict):
    """Lamps of the same room that work as one light, cited by lamp id (ADR-13)."""

    id: Slug
    name: NonEmptyStr
    lamps: list[Slug] = Field(min_length=1)


class Room(_Strict):
    id: Slug
    name: NonEmptyStr
    icon: str | None = None
    lamps: list[Lamp] = Field(default_factory=list)
    groups: list[Group] = Field(default_factory=list)


class Config(_Strict):
    rooms: list[Room]
