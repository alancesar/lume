import asyncio

from smarthouse.demo import DEMO_LAMP_IDS, OFFLINE_DEMO_LAMP_ID, seed_demo_lamps
from smarthouse.drivers.fake import FakeDriver


def test_seed_registers_expected_lamps() -> None:
    driver = FakeDriver()
    seed_demo_lamps(driver)
    assert set(DEMO_LAMP_IDS) == {"fake-teto", "fake-abajur", "fake-quarto"}
    for lamp_id in DEMO_LAMP_IDS:
        assert asyncio.run(driver.is_online(lamp_id)) is (lamp_id != OFFLINE_DEMO_LAMP_ID)


def test_seed_has_a_lamp_without_color() -> None:
    driver = FakeDriver()
    seed_demo_lamps(driver)
    online = ("fake-teto", "fake-abajur")
    flags = {i: asyncio.run(driver.get_state(i)).supports_color for i in online}
    assert flags == {"fake-teto": True, "fake-abajur": False}


def test_seed_has_exactly_one_offline_lamp() -> None:
    driver = FakeDriver()
    seed_demo_lamps(driver)
    offline = [i for i in DEMO_LAMP_IDS if not asyncio.run(driver.is_online(i))]
    assert offline == [OFFLINE_DEMO_LAMP_ID]
