import asyncio

from smarthouse.config import validate_config
from smarthouse.demo import (
    DEMO_CONFIG,
    DEMO_LAMP_IDS,
    OFFLINE_DEMO_LAMP_ID,
    seed_demo_lamps,
)
from smarthouse.drivers.fake import FakeDriver


def test_seed_registers_expected_lamps() -> None:
    driver = FakeDriver()
    seed_demo_lamps(driver)
    assert set(DEMO_LAMP_IDS) == {
        "fake-teto",
        "fake-spot",
        "fake-abajur",
        "fake-filamento",
        "fake-quarto",
    }
    for lamp_id in DEMO_LAMP_IDS:
        assert asyncio.run(driver.is_online(lamp_id)) is (lamp_id != OFFLINE_DEMO_LAMP_ID)


def test_seed_has_a_lamp_without_color() -> None:
    driver = FakeDriver()
    seed_demo_lamps(driver)
    online = ("fake-teto", "fake-abajur")
    flags = {i: asyncio.run(driver.get_state(i)).supports_color for i in online}
    assert flags == {"fake-teto": True, "fake-abajur": False}


def test_seed_has_a_brightness_only_lamp() -> None:
    driver = FakeDriver()
    seed_demo_lamps(driver)
    states = {i: asyncio.run(driver.get_state(i)) for i in ("fake-abajur", "fake-filamento")}
    assert {i: s.supports_color_temp for i, s in states.items()} == {
        "fake-abajur": True,
        "fake-filamento": False,
    }
    assert states["fake-filamento"].supports_color is False


def test_seed_has_exactly_one_offline_lamp() -> None:
    driver = FakeDriver()
    seed_demo_lamps(driver)
    offline = [i for i in DEMO_LAMP_IDS if not asyncio.run(driver.is_online(i))]
    assert offline == [OFFLINE_DEMO_LAMP_ID]


def test_demo_config_is_valid_and_uses_every_demo_lamp() -> None:
    result = validate_config(DEMO_CONFIG, DEMO_LAMP_IDS)
    assert result.issues == []
    assert result.unassigned == []


def test_demo_config_has_a_color_group_and_lamps_outside_it() -> None:
    config = validate_config(DEMO_CONFIG, DEMO_LAMP_IDS).config
    assert config is not None
    driver = FakeDriver()
    seed_demo_lamps(driver)
    (group,) = [group for room in config.rooms for group in room.groups]
    devices = {lamp.id: lamp.device for room in config.rooms for lamp in room.lamps}
    assert len(group.lamps) > 1
    assert len(devices) > len(group.lamps)
    for lamp_id in group.lamps:
        assert asyncio.run(driver.get_state(devices[lamp_id])).supports_color
