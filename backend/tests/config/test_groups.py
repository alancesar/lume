"""Lamp groups in the YAML (PRD 02, section 4)."""

import pytest

from smarthouse.config import ValidationResult, validate_config

KNOWN = ["d1", "d2", "d3"]

BASE = """\
rooms:
  - id: sala
    name: Sala
    lamps:
      - id: teto-1
        name: Teto 1
        device: d1
      - id: teto-2
        name: Teto 2
        device: d2
  - id: quarto
    name: Quarto
    lamps:
      - id: abajur
        name: Abajur
        device: d3
"""


def with_groups(groups: str) -> str:
    """BASE with `groups` in the first room; its first line is line 11."""
    head, tail = BASE.split("  - id: quarto\n")
    return f"{head}{groups}  - id: quarto\n{tail}"


def run(text: str) -> ValidationResult:
    return validate_config(text, KNOWN)


def only_issue(text: str) -> tuple[tuple[str | int, ...], str, int | None, int | None]:
    result = run(text)
    assert result.config is None
    assert len(result.issues) == 1, result.issues
    issue = result.issues[0]
    return issue.path, issue.message, issue.line, issue.column


def test_config_without_groups_is_still_valid() -> None:
    result = run(BASE)
    assert result.issues == []
    assert result.config is not None
    assert [room.groups for room in result.config.rooms] == [[], []]


def test_groups_keep_file_order_of_groups_and_lamps() -> None:
    result = run(
        with_groups("""\
    groups:
      - id: b
        name: Grupo B
        lamps: [teto-2]
      - id: a
        name: Grupo A
        lamps: [teto-1]
""")
    )
    assert result.issues == []
    assert result.config is not None
    groups = result.config.rooms[0].groups
    assert [(g.id, g.name, g.lamps) for g in groups] == [
        ("b", "Grupo B", ["teto-2"]),
        ("a", "Grupo A", ["teto-1"]),
    ]


def test_lamps_inside_a_group_keep_the_group_order() -> None:
    result = run(
        with_groups("    groups:\n      - {id: teto, name: Teto, lamps: [teto-2, teto-1]}\n")
    )
    assert result.config is not None
    assert result.config.rooms[0].groups[0].lamps == ["teto-2", "teto-1"]


@pytest.mark.parametrize("group_id", ["sala", "quarto", "teto-1"])
def test_group_id_may_repeat_a_room_or_lamp_id(group_id: str) -> None:
    text = with_groups(f"    groups:\n      - {{id: {group_id}, name: G, lamps: [teto-1]}}\n")
    assert run(text).issues == []


def test_duplicate_group_id_across_rooms_points_at_the_second() -> None:
    text = with_groups("    groups:\n      - {id: g, name: G, lamps: [teto-1]}\n")
    text += "    groups:\n      - {id: g, name: H, lamps: [abajur]}\n"
    path, message, line, column = only_issue(text)
    assert path == ("rooms", 1, "groups", 0, "id")
    assert message == "duplicate group id 'g' (first at line 12)"
    assert (line, column) == (20, 14)


def test_empty_group_is_an_error_at_the_list() -> None:
    text = with_groups("""\
    groups:
      - id: teto
        name: Teto
        lamps: []
""")
    path, _, line, column = only_issue(text)
    assert path == ("rooms", 0, "groups", 0, "lamps")
    assert (line, column) == (14, 16)


def test_group_without_lamps_field_is_an_error() -> None:
    path, _, line, column = only_issue(
        with_groups("    groups:\n      - id: teto\n        name: Teto\n")
    )
    assert path == ("rooms", 0, "groups", 0, "lamps")
    assert (line, column) == (12, 9)


def test_unknown_field_in_a_group_is_an_error_at_the_key() -> None:
    text = with_groups("""\
    groups:
      - id: teto
        name: Teto
        icon: sofa
        lamps: [teto-1]
""")
    path, _, line, column = only_issue(text)
    assert path == ("rooms", 0, "groups", 0, "icon")
    assert (line, column) == (14, 9)


@pytest.mark.parametrize("lamp", ["nope", "abajur"])  # unknown, and from another room
def test_lamp_not_in_the_same_room_is_an_error_at_the_reference(lamp: str) -> None:
    text = with_groups(f"""\
    groups:
      - id: teto
        name: Teto
        lamps:
          - teto-1
          - {lamp}
""")
    path, message, line, column = only_issue(text)
    assert path == ("rooms", 0, "groups", 0, "lamps", 1)
    assert message == f"lamp '{lamp}' is not in the lamps of room 'sala'"
    assert (line, column) == (16, 13)


def test_lamp_in_two_groups_is_an_error_at_the_second_use() -> None:
    text = with_groups("""\
    groups:
      - id: a
        name: A
        lamps: [teto-1]
      - id: b
        name: B
        lamps: [teto-2, teto-1]
""")
    path, message, line, column = only_issue(text)
    assert path == ("rooms", 0, "groups", 1, "lamps", 1)
    assert message == "lamp 'teto-1' is already in a group (line 14)"
    assert (line, column) == (17, 25)


def test_lamp_twice_in_the_same_group_is_an_error() -> None:
    path, message, line, column = only_issue(
        with_groups("    groups:\n      - {id: a, name: A, lamps: [teto-1, teto-1]}\n")
    )
    assert path == ("rooms", 0, "groups", 0, "lamps", 1)
    assert message == "lamp 'teto-1' is already in a group (line 12)"
    assert (line, column) == (12, 42)
