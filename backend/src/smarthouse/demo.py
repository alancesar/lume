"""Demo data for `--fake` mode."""

from smarthouse.config import ConfigStore
from smarthouse.drivers.fake import FakeDriver
from smarthouse.settings import Settings

DEMO_LAMP_IDS: tuple[str, ...] = (
    "fake-teto",
    "fake-spot",
    "fake-abajur",
    "fake-filamento",
    "fake-quarto",
)
OFFLINE_DEMO_LAMP_ID = "fake-quarto"
NO_COLOR_DEMO_LAMP_IDS = frozenset({"fake-abajur", "fake-filamento"})
BRIGHTNESS_ONLY_DEMO_LAMP_ID = "fake-filamento"

DEMO_CONFIG_FILENAME = "config.fake.yaml"
DEMO_CONFIG = """\
# Demo rooms of `--fake`, used while there is no config.yaml. Edit freely.
rooms:
  - id: sala
    name: Sala
    icon: sofa
    lamps:
      - id: teto
        name: Luminária do teto
        device: fake-teto
      - id: spot
        name: Spot da estante
        device: fake-spot
      - id: abajur
        name: Abajur
        device: fake-abajur
      - id: filamento
        name: Lâmpada de filamento
        device: fake-filamento
    groups:
      - id: teto
        name: Teto
        lamps: [teto, spot]
  - id: quarto
    name: Quarto
    icon: bed
    lamps:
      - id: quarto
        name: Luz do quarto
        device: fake-quarto
"""


def seed_demo_lamps(driver: FakeDriver) -> None:
    """Register the demo lamps: one stays offline, one is white only, one brightness only."""
    for lamp_id in DEMO_LAMP_IDS:
        driver.register(
            lamp_id,
            online=lamp_id != OFFLINE_DEMO_LAMP_ID,
            supports_color=lamp_id not in NO_COLOR_DEMO_LAMP_IDS,
            supports_color_temp=lamp_id != BRIGHTNESS_ONLY_DEMO_LAMP_ID,
        )


def demo_config_store(settings: Settings) -> ConfigStore:
    """The user's config.yaml when there is one, else a demo config in its own file.

    The demo never goes to config.yaml: the real mode shares the data dir, and
    onboarding would take a file with fake lamps for the user's own.
    """
    store = ConfigStore.from_settings(settings)
    if store.path.exists():
        return store
    demo = ConfigStore(settings.data_dir / DEMO_CONFIG_FILENAME)
    demo.create(DEMO_CONFIG, DEMO_LAMP_IDS)
    return demo
