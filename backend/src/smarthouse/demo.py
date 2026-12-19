"""Demo data for `--fake` mode."""

from smarthouse.drivers.fake import FakeDriver

DEMO_LAMP_IDS: tuple[str, ...] = ("fake-teto", "fake-abajur", "fake-quarto")
OFFLINE_DEMO_LAMP_ID = "fake-quarto"


def seed_demo_lamps(driver: FakeDriver) -> None:
    """Register the demo lamps; one stays offline to exercise the unhappy path."""
    for lamp_id in DEMO_LAMP_IDS:
        driver.register(lamp_id, online=lamp_id != OFFLINE_DEMO_LAMP_ID)
