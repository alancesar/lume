"""Send one command to several lamps at once (rooms and groups; ADR-14).

Each lamp goes through ``CommandService`` (per-device lock, desired values,
timeout and retry) concurrently, and one lamp failing never stops the others.
Lamps the store says are offline are not commanded.
"""

import asyncio
import logging
from collections.abc import Sequence
from dataclasses import dataclass

from smarthouse.api.state import lamp_out
from smarthouse.config import Lamp
from smarthouse.drivers import (
    DeviceOfflineError,
    DriverError,
    LampCommand,
    UnknownDeviceError,
    UnsupportedCommandError,
)
from smarthouse.state import StateStore
from smarthouse.state.commands import CommandService

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class FanoutResult:
    """Lamp ids by outcome, each list in the order the lamps were given.

    ``skipped_offline`` holds the lamps that were not commanded and the ones
    that turned out to be offline while commanded.
    """

    ok: list[str]
    skipped_offline: list[str]
    failed: list[str]


def online_lamps(lamps: Sequence[Lamp], state_store: StateStore) -> list[Lamp]:
    """The lamps the store believes online, in the given order."""
    return [lamp for lamp in lamps if lamp_out(lamp, state_store).online]


async def command_lamps(
    service: CommandService, lamps: Sequence[Lamp], targets: Sequence[Lamp], command: LampCommand
) -> FanoutResult:
    """Send `command` to `targets` (the online ones among `lamps`) and report on `lamps`."""

    async def run(lamp: Lamp) -> str:
        try:
            await service.execute(lamp.device, command)
        except (DeviceOfflineError, UnknownDeviceError):
            return "offline"
        except (DriverError, UnsupportedCommandError):
            return "failed"
        except Exception:  # one odd lamp must not hide the report of the others
            logger.exception("unexpected error commanding lamp %s", lamp.id)
            return "failed"
        return "ok"

    results = await asyncio.gather(*(run(lamp) for lamp in targets))
    outcomes = {lamp.id: outcome for lamp, outcome in zip(targets, results, strict=True)}

    def having(outcome: str) -> list[str]:
        # A lamp that is not a target was skipped for being offline.
        return [lamp.id for lamp in lamps if outcomes.get(lamp.id, "offline") == outcome]

    return FanoutResult(having("ok"), having("offline"), having("failed"))
