"""Initial YAML generated at the end of onboarding (PRD 01, section 3; issue #35)."""

import re

import pytest
import yaml

from smarthouse.config import parse_config, validate_config
from smarthouse.config.initial import (
    HOME_ROOM_ID,
    HOME_ROOM_NAME,
    initial_config_text,
    slugify,
    unique_slug,
)

SLUG = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Lâmpada da Sala", "lampada-da-sala"),
        ("Luminária do teto", "luminaria-do-teto"),
        ("Coração  -- Ação!", "coracao-acao"),
        ("  Quarto_2 (casal) ", "quarto-2-casal"),
        ("ÇÃO ÊÍÕ", "cao-eio"),
        ("Casa", "casa"),
        ("🔥💡", ""),
        ("---", ""),
        ("", ""),
    ],
)
def test_slugify(text: str, expected: str) -> None:
    assert slugify(text) == expected


def test_unique_slug_suffixes_and_skips_natural_clashes() -> None:
    taken: set[str] = set()
    assert unique_slug("sala", taken) == "sala"
    assert unique_slug("sala-2", taken) == "sala-2"
    assert unique_slug("sala", taken) == "sala-3"
    assert unique_slug("sala", taken) == "sala-4"
    assert taken == {"sala", "sala-2", "sala-3", "sala-4"}


DEVICES = [
    ("dev-1", "Lâmpada da Sala"),
    ("dev-2", "Lâmpada da sala"),
    ("dev-3", "Lampada da Sala!"),
    ("dev-4", "💡"),
    ("BF3A_x", "🔥"),
    ("💡", "✨"),
    ("dev-7", 'Teto: "principal" # 1'),
    ("123", "yes"),
    ("dev-9", "null"),
    ("dev-10", "  Abajur  "),
    ("dev-11", "a\nb"),
    ("dev-12", "Casa"),
]


def test_generated_yaml_validates_with_one_room_casa_holding_every_device() -> None:
    text = initial_config_text(DEVICES)
    known = [device_id for device_id, _ in DEVICES]
    result = validate_config(text, known)
    assert result.issues == []
    assert result.unassigned == []
    assert result.config is not None
    (room,) = result.config.rooms
    assert (room.id, room.name, room.icon) == (HOME_ROOM_ID, HOME_ROOM_NAME, None)
    assert HOME_ROOM_ID == "casa"
    assert [lamp.device for lamp in room.lamps] == known
    # Names round-trip, including quotes, colons, '#', YAML keywords and newlines.
    assert [lamp.name for lamp in room.lamps] == [name.strip() for _, name in DEVICES]


def test_generated_ids_are_unique_deterministic_slugs() -> None:
    text = initial_config_text(DEVICES)
    assert initial_config_text(DEVICES) == text
    lamps = parse_config(text).rooms[0].lamps
    ids = [lamp.id for lamp in lamps]
    assert all(SLUG.match(i) for i in ids)
    assert len(set(ids)) == len(ids)
    assert ids[:6] == [
        "lampada-da-sala",
        "lampada-da-sala-2",
        "lampada-da-sala-3",
        "lamp-dev-4",
        "lamp-bf3a-x",
        "lamp",
    ]
    assert ids[6:] == ["teto-principal-1", "yes", "null", "abajur", "a-b", "casa"]


def test_generated_yaml_is_readable_and_has_no_secrets() -> None:
    text = initial_config_text([("dev-1", "Lâmpada da Sala")])
    assert text.startswith("#")
    assert "Lâmpada da Sala" in text  # unicode kept, not escaped
    data = yaml.safe_load(text)
    assert list(data) == ["rooms"]
    assert list(data["rooms"][0]) == ["id", "name", "lamps"]
    assert list(data["rooms"][0]["lamps"][0]) == ["id", "name", "device"]


def test_no_devices_still_gives_valid_yaml() -> None:
    result = validate_config(initial_config_text([]), [])
    assert result.issues == []
