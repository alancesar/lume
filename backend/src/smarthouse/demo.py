"""Demo data for `--fake` mode."""

from smarthouse.drivers.fake import FakeDriver

DEMO_LAMP_IDS: tuple[str, ...] = ("fake-teto", "fake-abajur", "fake-quarto")
OFFLINE_DEMO_LAMP_ID = "fake-quarto"
NO_COLOR_DEMO_LAMP_ID = "fake-abajur"


def seed_demo_lamps(driver: FakeDriver) -> None:
    """Register the demo lamps: one stays offline, one has no colour (white only)."""
    for lamp_id in DEMO_LAMP_IDS:
        driver.register(
            lamp_id,
            online=lamp_id != OFFLINE_DEMO_LAMP_ID,
            supports_color=lamp_id != NO_COLOR_DEMO_LAMP_ID,
        )
