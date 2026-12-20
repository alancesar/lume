"""Turning a cloud device list into stored devices.

Only lights are imported; every device that is not stored comes back in
``skipped`` with a reason, so the owner sees what was dropped (``invalid`` is a
cloud entry without an id, reported with ``id`` ``""``). Re-import skips
ids already stored (``exists``) and never updates them: no upsert yet, so a
lamp re-paired with a new key must be removed and added again.
"""

import builtins
from dataclasses import dataclass
from typing import Literal

from smarthouse.devices import Device, DeviceRepository, DuplicateDeviceError
from smarthouse.onboarding.cloud import CloudDevice

# Tuya product categories imported as lamps: dj = light bulb, dd = light strip,
# xdd = ceiling light, fwd = ambient light, dc = string lights. Everything else
# (plugs, sensors, gateways...) is out of scope for v1 (PRD 01, section 9).
LIGHT_CATEGORIES = frozenset({"dj", "dd", "xdd", "fwd", "dc"})

SkipReason = Literal["invalid", "not_a_light", "sub_device", "no_local_key", "exists"]


@dataclass(frozen=True)
class SkippedDevice:
    id: str
    name: str
    reason: SkipReason


@dataclass(frozen=True)
class ImportResult:
    imported: builtins.list[Device]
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
    """Store the lights among ``devices``. Blocking (SQLite)."""
    imported: list[Device] = []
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
        skipped.append(SkippedDevice(device.id, name, reason))
    return ImportResult(imported, skipped)
