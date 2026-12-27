"""Cross-entity rules (PRD 01 and PRD 02, section 4 of each) on top of the schema.

Never raises for content problems: syntax, schema and consistency errors all
come back as ``ConfigIssue`` so the API can report them uniformly.
"""

from collections.abc import Sequence
from dataclasses import dataclass, field

from smarthouse.config.loader import (
    ConfigIssue,
    ConfigSchemaError,
    ConfigSyntaxError,
    load_with_positions,
)
from smarthouse.config.positions import Positions
from smarthouse.config.schema import Config


@dataclass(frozen=True)
class ValidationResult:
    """``config`` is set only when ``issues`` is empty.

    ``unassigned`` lists known devices not used by any lamp, in the order of
    the known-devices input. It is empty when the text did not parse into a
    schema-valid config, since the assignment is then unknown.
    """

    config: Config | None
    issues: list[ConfigIssue] = field(default_factory=list)
    unassigned: list[str] = field(default_factory=list)


def validate_config(text: str, known_devices: Sequence[str]) -> ValidationResult:
    try:
        config, positions = load_with_positions(text)
    except ConfigSyntaxError as exc:
        return ValidationResult(None, [ConfigIssue((), exc.message, exc.line, exc.column)])
    except ConfigSchemaError as exc:
        return ValidationResult(None, exc.issues)

    issues = _check(config, positions, set(known_devices))
    used = {lamp.device for room in config.rooms for lamp in room.lamps}
    unassigned = list(dict.fromkeys(d for d in known_devices if d not in used))
    return ValidationResult(None if issues else config, issues, unassigned)


def _check(config: Config, positions: Positions, known: set[str]) -> list[ConfigIssue]:
    issues: list[ConfigIssue] = []
    room_ids: dict[str, int] = {}
    lamp_ids: dict[str, int] = {}
    devices: dict[str, int] = {}
    group_ids: dict[str, int] = {}

    def report(path: tuple[str | int, ...], message: str) -> None:
        where = positions.value_position(path)
        line, column = where if where else (None, None)
        issues.append(ConfigIssue(path, message, line, column))

    def line_of(path: tuple[str | int, ...]) -> int:
        return (positions.value_position(path) or (0, 0))[0]

    for ri, room in enumerate(config.rooms):
        id_path = ("rooms", ri, "id")
        if room.id in room_ids:
            report(id_path, f"duplicate room id '{room.id}' (first at line {room_ids[room.id]})")
        else:
            room_ids[room.id] = line_of(id_path)
        for li, lamp in enumerate(room.lamps):
            base = ("rooms", ri, "lamps", li)
            if lamp.id in lamp_ids:
                report(
                    (*base, "id"),
                    f"duplicate lamp id '{lamp.id}' (first at line {lamp_ids[lamp.id]})",
                )
            else:
                lamp_ids[lamp.id] = line_of((*base, "id"))
            device_path = (*base, "device")
            if lamp.device in devices:
                report(
                    device_path,
                    f"device '{lamp.device}' is already assigned to another lamp "
                    f"(line {devices[lamp.device]})",
                )
            else:
                devices[lamp.device] = line_of(device_path)
            if lamp.device not in known:
                report(device_path, f"unknown device '{lamp.device}'")
        room_lamps = {lamp.id for lamp in room.lamps}
        grouped: dict[str, int] = {}  # lamp id -> line of its first use in a group
        for gi, group in enumerate(room.groups):
            group_path = ("rooms", ri, "groups", gi)
            if group.id in group_ids:
                report(
                    (*group_path, "id"),
                    f"duplicate group id '{group.id}' (first at line {group_ids[group.id]})",
                )
            else:
                group_ids[group.id] = line_of((*group_path, "id"))
            for li, lamp_id in enumerate(group.lamps):
                ref_path = (*group_path, "lamps", li)
                if lamp_id not in room_lamps:
                    report(ref_path, f"lamp '{lamp_id}' is not in the lamps of room '{room.id}'")
                elif lamp_id in grouped:
                    report(
                        ref_path,
                        f"lamp '{lamp_id}' is already in a group (line {grouped[lamp_id]})",
                    )
                else:
                    grouped[lamp_id] = line_of(ref_path)
    return issues
