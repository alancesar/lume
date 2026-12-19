import pytest

from smarthouse.config.consistency import ValidationResult, validate_config

TWO_LAMPS = """\
rooms:
  - id: sala
    name: Sala
    lamps:
      - id: teto
        name: Teto
        device: d1
      - id: abajur
        name: Abajur
        device: d2
"""


def run(text: str, known: list[str]) -> ValidationResult:
    return validate_config(text, known)


def positions(result: ValidationResult) -> list[tuple[str, int | None, int | None]]:
    return [(i.message, i.line, i.column) for i in result.issues]


def test_valid_config_returns_config_and_no_issues() -> None:
    result = run(TWO_LAMPS, ["d1", "d2"])
    assert result.issues == []
    assert result.config is not None
    assert [r.id for r in result.config.rooms] == ["sala"]
    assert result.unassigned == []


def test_unassigned_devices_keep_known_order_and_are_not_errors() -> None:
    result = run(TWO_LAMPS, ["z9", "d1", "a1", "d2", "m5", "a1"])
    assert result.issues == []
    assert result.config is not None
    assert result.unassigned == ["z9", "a1", "m5"]


def test_unknown_device_points_at_the_device_value() -> None:
    result = run(TWO_LAMPS, ["d1"])
    assert result.config is None
    assert len(result.issues) == 1
    issue = result.issues[0]
    assert issue.path == ("rooms", 0, "lamps", 1, "device")
    assert "d2" in issue.message and "unknown" in issue.message
    assert (issue.line, issue.column) == (10, 17)
    assert result.unassigned == []


def test_same_device_in_two_rooms_is_an_error_at_the_second_use() -> None:
    text = """\
rooms:
  - id: sala
    name: Sala
    lamps:
      - id: teto
        name: Teto
        device: d1
  - id: quarto
    name: Quarto
    lamps:
      - id: luz
        name: Luz
        device: d1
"""
    result = run(text, ["d1"])
    assert result.config is None
    assert len(result.issues) == 1
    issue = result.issues[0]
    assert issue.path == ("rooms", 1, "lamps", 0, "device")
    assert "line 7" in issue.message
    assert (issue.line, issue.column) == (13, 17)


def test_same_device_twice_in_one_room_is_an_error() -> None:
    text = TWO_LAMPS.replace("device: d2", "device: d1")
    result = run(text, ["d1"])
    assert [(i.path, i.line, i.column) for i in result.issues] == [
        (("rooms", 0, "lamps", 1, "device"), 10, 17)
    ]


def test_duplicate_room_ids_point_at_the_second_id() -> None:
    text = """\
rooms:
  - id: sala
    name: Sala
  - id: sala
    name: Outra
"""
    result = run(text, [])
    assert result.config is None
    assert [(i.path, i.line, i.column) for i in result.issues] == [(("rooms", 1, "id"), 4, 9)]
    assert "sala" in result.issues[0].message


def test_lamp_ids_must_be_unique_globally_across_rooms() -> None:
    text = """\
rooms:
  - id: sala
    name: Sala
    lamps:
      - id: teto
        name: T
        device: d1
  - id: quarto
    name: Quarto
    lamps:
      - id: teto
        name: T2
        device: d2
"""
    result = run(text, ["d1", "d2"])
    assert [(i.path, i.line, i.column) for i in result.issues] == [
        (("rooms", 1, "lamps", 0, "id"), 11, 13)
    ]


def test_room_and_lamp_ids_are_separate_namespaces() -> None:
    text = TWO_LAMPS.replace("id: sala", "id: teto").replace("device: d2", "device: d1")
    text = text.replace("id: abajur", "id: luz")
    text = text.split("      - id: luz")[0]
    result = run(text, ["d1"])
    assert result.issues == []


def test_multiple_issues_are_reported_in_file_order() -> None:
    text = TWO_LAMPS.replace("id: abajur", "id: teto")
    result = run(text, [])
    assert [(i.path[-1], i.line) for i in result.issues] == [
        ("device", 7),
        ("id", 8),
        ("device", 10),
    ]


def test_syntax_error_becomes_a_positioned_issue() -> None:
    text = "rooms:\n  - id: sala\n    name: [unclosed\n    icon: sofa\n"
    result = run(text, ["d1"])
    assert result.config is None
    assert len(result.issues) == 1
    assert result.issues[0].path == ()
    assert (result.issues[0].line, result.issues[0].column) == (4, 9)
    assert result.unassigned == []


def test_schema_issues_carry_value_positions() -> None:
    text = "rooms:\n  - id: Sala\n    name: Sala\n"
    result = run(text, [])
    assert result.config is None
    assert [(i.path, i.line, i.column) for i in result.issues] == [(("rooms", 0, "id"), 2, 9)]


def test_missing_field_falls_back_to_the_enclosing_mapping() -> None:
    text = "rooms:\n  - id: sala\n    lamps:\n      - id: teto\n        device: d1\n"
    result = run(text, [])
    got = {(i.path, i.line, i.column) for i in result.issues}
    assert (("rooms", 0, "name"), 2, 5) in got
    assert (("rooms", 0, "lamps", 0, "name"), 4, 9) in got


def test_unknown_key_points_at_the_key() -> None:
    text = "rooms:\n  - id: sala\n    name: Sala\n    color: red\n"
    result = run(text, [])
    assert [(i.path, i.line, i.column) for i in result.issues] == [(("rooms", 0, "color"), 4, 5)]


def test_missing_rooms_falls_back_to_document_root() -> None:
    result = run("{}\n", [])
    assert [(i.path, i.line, i.column) for i in result.issues] == [(("rooms",), 1, 1)]


@pytest.mark.parametrize(
    ("text", "line", "column"),
    [
        ("rooms: []\nrooms: []\n", 2, 1),
        (
            "rooms:\n  - id: sala\n    name: A\n    name: B\n",
            4,
            5,
        ),
    ],
)
def test_duplicate_mapping_keys_are_errors_at_the_second_key(
    text: str, line: int, column: int
) -> None:
    result = run(text, [])
    assert result.config is None
    assert len(result.issues) == 1
    assert "duplicate" in result.issues[0].message
    assert (result.issues[0].line, result.issues[0].column) == (line, column)


def test_recursive_yaml_alias_does_not_hang() -> None:
    result = run("rooms: &a [*a]\n", [])
    assert result.config is None
    assert result.issues


def billion_laughs(levels: int) -> str:
    lines = ["l0: &l0 [x]"]
    for n in range(1, levels):
        refs = ", ".join([f"*l{n - 1}"] * 4)
        lines.append(f"l{n}: &l{n} [{refs}]")
    return "rooms: []\n" + "\n".join(lines) + "\n"


def test_alias_fan_out_is_not_walked_exponentially() -> None:
    import time

    start = time.monotonic()
    result = run(billion_laughs(25), [])
    assert time.monotonic() - start < 2.0
    assert result.config is None
    assert result.issues  # the extra keys are schema errors; the point is it returns


def test_alias_walk_visits_each_node_once() -> None:
    from smarthouse.config import positions

    walked = positions.compose_positions(billion_laughs(10))
    # each aliased level is recorded but not re-descended: far fewer than 4**9 paths
    assert len(walked.values) < 200


def test_deeply_nested_input_is_an_issue_not_a_crash() -> None:
    result = run("rooms: " + "[" * 3000, [])
    assert result.config is None
    assert len(result.issues) == 1
    assert "nested too deeply" in result.issues[0].message
    assert (result.issues[0].line, result.issues[0].column) == (1, 1)


def test_multiple_documents_message_is_explicit() -> None:
    result = run("rooms: []\n---\nrooms: []\n", [])
    assert result.config is None
    assert result.issues[0].message.startswith("multiple YAML documents are not supported")
    assert result.issues[0].line == 2
