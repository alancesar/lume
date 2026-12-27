"""Turning a cloud device list into stored devices.

Only lights are imported; every device that is not stored comes back in
``skipped`` with a reason, so the owner sees what was dropped (``invalid`` is a
cloud entry without an id, reported with ``id`` ``""``).

Re-import compares the key of an id already stored: a different one (the lamp was
paired again in the Tuya app) replaces it and the device comes back in ``updated``;
the same one is skipped as ``exists``. Nothing else of a stored device changes.
"""

import builtins
import contextlib
from dataclasses import dataclass
from typing import Literal

from smarthouse.devices import (
    Device,
    DeviceNotFoundError,
    DeviceRepository,
    DuplicateDeviceError,
)
from smarthouse.onboarding.cloud import CloudDevice

# Tuya product categories imported as lamps: dj = light bulb, dd = light strip,
# xdd = ceiling light, fwd = ambient light, dc = string lights, dsd = filament
# bulb (power and brightness only). Everything else (plugs, sensors, gateways...) is out
# of scope for v1 (PRD 01, section 9).
LIGHT_CATEGORIES = frozenset({"dj", "dd", "xdd", "fwd", "dc", "dsd"})

SkipReason = Literal["invalid", "not_a_light", "sub_device", "no_local_key", "exists"]


@dataclass(frozen=True)
class SkippedDevice:
    id: str
    name: str
    reason: SkipReason


@dataclass(frozen=True)
class ImportResult:
    imported: builtins.list[Device]
    updated: builtins.list[Device]
    skipped: builtins.list[SkippedDevice]


def _reason(device: CloudDevice) -> SkipReason | None:
    if not device.id.strip():
        return "invalid"
    if device.sub:
        return "sub_device"
    if device.category not in LIGHT_CATEGORIES:
        return "not_a_light"
    if not device.local_key.strip():
        return "no_local_key"
    return None


def import_devices(repo: DeviceRepository, devices: builtins.list[CloudDevice]) -> ImportResult:
    """Store the lights among ``devices``, or their new keys. Blocking (SQLite)."""
    imported: list[Device] = []
    updated: list[Device] = []
    skipped: list[SkippedDevice] = []
    for device in devices:
        name = device.name.strip() or device.id
        reason = _reason(device)
        if reason is None:
            try:
                imported.append(repo.add(device.id, name, device.local_key))
                continue
            except DuplicateDeviceError:
                reason = "exists"
                # Removed since the add: leave it removed and go on with the others.
                with contextlib.suppress(DeviceNotFoundError):
                    if repo.update_local_key(device.id, device.local_key):
                        updated.append(repo.get(device.id))
                        continue
        skipped.append(SkippedDevice(device.id, name, reason))
    return ImportResult(imported, updated, skipped)
