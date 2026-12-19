import pytest

from smarthouse.config.loader import (
    ConfigIssue,
    ConfigSchemaError,
    ConfigSyntaxError,
    parse_config,
)

VALID = """\
rooms:
  - id: sala
    name: Sala
    icon: sofa
    lamps:
      - id: teto
        name: Luminária do teto
        device: bf3a1c9e2d7b4f60a1xyz
      - id: abajur
        name: Abajur
        device: dev2
  - id: quarto
    name: Quarto
    lamps: []
"""


def schema_issues(text: str) -> list[ConfigIssue]:
    with pytest.raises(ConfigSchemaError) as exc:
        parse_config(text)
    return exc.value.issues


def room_with(lamp_or_room_fields: str) -> str:
    return f"rooms:\n  - id: sala\n    name: Sala\n{lamp_or_room_fields}"


def test_valid_config_preserves_file_order() -> None:
    config = parse_config(VALID)
    assert [r.id for r in config.rooms] == ["sala", "quarto"]
    assert [lamp.id for lamp in config.rooms[0].lamps] == ["teto", "abajur"]
    assert config.rooms[0].icon == "sofa"
    assert config.rooms[1].icon is None
    assert config.rooms[0].lamps[0].device == "bf3a1c9e2d7b4f60a1xyz"
    assert config.rooms[1].lamps == []


def test_empty_rooms_and_missing_lamps_are_allowed() -> None:
    assert parse_config("rooms: []").rooms == []
    assert parse_config(room_with("")).rooms[0].lamps == []


@pytest.mark.parametrize("slug", ["Sala", "sala 2", "-sala", "sala-", "sa--la", "sala_x", ""])
def test_bad_slug_is_rejected(slug: str) -> None:
    issues = schema_issues(f"rooms:\n  - id: '{slug}'\n    name: Sala\n")
    assert any(i.path == ("rooms", 0, "id") for i in issues)


@pytest.mark.parametrize("slug", ["sala", "sala-2", "a", "0", "quarto-do-bebe"])
def test_good_slug_is_accepted(slug: str) -> None:
    assert parse_config(f"rooms:\n  - id: '{slug}'\n    name: Sala\n").rooms[0].id == slug


def test_bad_lamp_slug_reports_full_path() -> None:
    text = room_with("    lamps:\n      - id: Teto\n        name: T\n        device: d\n")
    assert any(i.path == ("rooms", 0, "lamps", 0, "id") for i in schema_issues(text))


def test_missing_required_fields() -> None:
    text = room_with("    lamps:\n      - id: teto\n")
    paths = {i.path for i in schema_issues(text)}
    assert ("rooms", 0, "lamps", 0, "name") in paths
    assert ("rooms", 0, "lamps", 0, "device") in paths
    assert ("rooms",) in {i.path for i in schema_issues("{}")}
    assert ("rooms", 0, "name") in {i.path for i in schema_issues("rooms:\n  - id: sala\n")}


def test_empty_name_and_device_are_rejected() -> None:
    text = room_with("    lamps:\n      - id: teto\n        name: ''\n        device: ''\n")
    paths = {i.path for i in schema_issues(text)}
    assert ("rooms", 0, "lamps", 0, "name") in paths
    assert ("rooms", 0, "lamps", 0, "device") in paths


def test_unknown_keys_are_rejected_at_every_level() -> None:
    assert any(i.path == ("extra",) for i in schema_issues("rooms: []\nextra: 1\n"))
    assert any(
        i.path == ("rooms", 0, "color") for i in schema_issues(room_with("    color: red\n"))
    )
    text = room_with(
        "    lamps:\n      - id: t\n        name: T\n        device: d\n        x: 1\n"
    )
    assert any(i.path == ("rooms", 0, "lamps", 0, "x") for i in schema_issues(text))


@pytest.mark.parametrize(
    "text", ["", "   \n", "# only a comment\n", "- a\n- b\n", "just text\n", "42\n"]
)
def test_empty_or_non_mapping_document_is_a_schema_error(text: str) -> None:
    issues = schema_issues(text)
    assert issues
    assert issues[0].path == ()
    assert issues[0].line is None and issues[0].column is None


def test_syntax_error_reports_one_based_line_and_column() -> None:
    text = "rooms:\n  - id: sala\n    name: [unclosed\n    icon: sofa\n"
    with pytest.raises(ConfigSyntaxError) as exc:
        parse_config(text)
    assert exc.value.line == 4
    assert exc.value.column == 9
    assert exc.value.message
    assert "line 4" in str(exc.value) and "column 9" in str(exc.value)


def test_syntax_error_on_tab_indentation() -> None:
    with pytest.raises(ConfigSyntaxError) as exc:
        parse_config("rooms:\n\t- id: sala\n")
    assert (exc.value.line, exc.value.column) == (2, 1)


def test_unsafe_python_tags_are_rejected_not_executed() -> None:
    text = "rooms: !!python/object/apply:os.system ['echo pwned']\n"
    with pytest.raises(ConfigSyntaxError) as exc:
        parse_config(text)
    assert exc.value.line == 1


def test_parse_config_schema_issues_carry_positions() -> None:
    issues = schema_issues("rooms:\n  - id: Sala\n    name: Sala\n")
    assert [(i.path, i.line, i.column) for i in issues] == [(("rooms", 0, "id"), 2, 9)]


@pytest.mark.parametrize("blank", ["' '", "'   '", '"\t"'])
def test_whitespace_only_values_are_rejected(blank: str) -> None:
    text = room_with(
        f"    lamps:\n      - id: teto\n        name: {blank}\n        device: {blank}\n"
    )
    paths = {i.path for i in schema_issues(text)}
    assert ("rooms", 0, "lamps", 0, "name") in paths
    assert ("rooms", 0, "lamps", 0, "device") in paths
    assert ("rooms", 0, "name") in {
        i.path for i in schema_issues(f"rooms:\n  - id: sala\n    name: {blank}\n")
    }


def test_surrounding_whitespace_is_stripped_from_name_and_device() -> None:
    text = room_with(
        "    lamps:\n      - id: teto\n        name: ' Teto '\n        device: ' d1 '\n"
    )
    lamp = parse_config(text).rooms[0].lamps[0]
    assert (lamp.name, lamp.device) == ("Teto", "d1")


def test_duplicate_keys_raise_schema_error_with_position() -> None:
    issues = schema_issues("rooms: []\nrooms: []\n")
    assert [(i.path, i.line, i.column) for i in issues] == [(("rooms",), 2, 1)]
    assert "duplicate" in issues[0].message


def test_parse_config_deep_nesting_raises_syntax_error() -> None:
    with pytest.raises(ConfigSyntaxError) as exc:
        parse_config("rooms: " + "[" * 3000)
    assert "nested too deeply" in exc.value.message
    assert (exc.value.line, exc.value.column) == (1, 1)


def test_parse_config_multiple_documents_is_a_syntax_error() -> None:
    with pytest.raises(ConfigSyntaxError) as exc:
        parse_config("rooms: []\n---\nrooms: []\n")
    assert "multiple YAML documents are not supported" in exc.value.message
