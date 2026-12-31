"""Manual device registration and removal (PRD 01, sections 3 and 6; ADR-04, ADR-12).

``POST /devices`` stores a device and its ``local_key`` through the ``DeviceRepository``
(encrypted) and answers 201 with the device, never the key. The new id is loaded into
the state store at once, and a LAN scan is asked for, so a lamp stored without an IP
comes online without waiting for the next periodic one. If there is no config file yet,
the initial YAML (room "Casa", every stored device) is written as at the end of a cloud
import (``ensure_initial_config``). The 201 body is the device plus ``initial_config``,
which tells what happened, as in ``POST /onboarding/import``:

- ``created``: the file was written, with the new lamp in "Casa".
- ``exists``: a config file was already there and is untouched, so the new lamp is
  in no room until the owner adds it to the YAML.
- ``failed``: the device is stored, but the file could not be written. Sending the
  same device again is a 409; ``POST /onboarding/config`` retries only the file.

``skipped`` (an empty repository) is in the type but cannot happen here.

``DELETE /devices/{id}`` removes any stored device, manual or imported, and answers
204 without a body. The removal is logical: the row and its encrypted key stay in the
database, and adding or importing the same id brings the device back with the data
sent. The lamp leaves the state store at once. The YAML is not edited (ADR-06): a lamp
still in it is shown offline, and validating or saving the YAML reports the unknown
device until the owner takes it out. The master key is not needed.

Errors:
- 404 ``{"detail": "device not found"}`` (DELETE): never stored, or already removed.
- 409 ``{"detail": "device already exists"}``: the id is stored already; nothing
  is updated (a cloud import can update its key).
- 422 is always a ``ConfigReport``: one issue per bad field, ``path`` being the
  field and ``message`` pydantic's text. The submitted values are never echoed.
- 503 ``{"detail": "device store unavailable"}`` when the app has no repository, or
  when the master key on disk is missing, too open, malformed or does not decrypt
  the stored keys. Nothing is stored; the log has the error type and the path.
- 500: SQLite and file system errors are not caught; their messages carry paths only.
"""

import asyncio
import logging
from collections.abc import Callable
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, IPvAnyAddress, SecretStr, field_validator

from lume.api.config import InitialConfig, ensure_initial_config
from lume.api.deps import (
    ConfigReport,
    device_store_errors_as_503,
    fresh_device_repository,
    get_device_repository,
)
from lume.devices import (
    Device,
    DeviceNotFoundError,
    DeviceRepository,
    DuplicateDeviceError,
)
from lume.state import StateStore

logger = logging.getLogger(__name__)

ProtocolVersion = Literal["3.1", "3.2", "3.3", "3.4", "3.5"]


def not_blank(value: str | SecretStr) -> str | SecretStr:
    text = value.get_secret_value() if isinstance(value, SecretStr) else value
    if not text.strip():
        raise ValueError("must not be blank")
    return value


class DeviceIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=100)
    local_key: SecretStr = Field(min_length=1, max_length=64)
    ip: IPvAnyAddress | None = None
    version: ProtocolVersion | None = None

    _not_blank = field_validator("id", "name", "local_key")(not_blank)


class DeviceOut(BaseModel):
    """A stored device. There is deliberately no key field."""

    id: str
    name: str
    ip: str | None
    version: str | None
    created_at: datetime


class DeviceCreatedOut(DeviceOut):
    initial_config: InitialConfig


def device_out(device: Device) -> DeviceOut:
    return DeviceOut(
        id=device.id,
        name=device.name,
        ip=device.ip,
        version=device.version,
        created_at=device.created_at,
    )


def request_scan(request: Request) -> None:
    """Ask the driver, if it has discovery, to look for the lamps on the LAN now."""
    scan: Callable[[], None] | None = getattr(request.app.state, "request_scan", None)
    if scan is not None:
        scan()


async def load_new_devices(request: Request) -> None:
    """Read the lamps just stored into the state store; the others are left alone."""
    state_store: StateStore | None = getattr(request.app.state, "state_store", None)
    if state_store is not None:
        await state_store.load_new()


router = APIRouter()


@router.post(
    "/devices",
    status_code=201,
    response_model=DeviceCreatedOut,
    responses={
        409: {"description": "A device with this id already exists"},
        422: {"model": ConfigReport, "description": "Invalid body"},
        503: {"description": "No device store, or its master key is unusable"},
    },
)
async def add_device(
    body: DeviceIn,
    request: Request,
    repo: Annotated[DeviceRepository, Depends(get_device_repository)],
) -> DeviceCreatedOut:
    try:
        with device_store_errors_as_503():
            fresh = await asyncio.to_thread(fresh_device_repository, repo)
            device = await asyncio.to_thread(
                fresh.add,
                body.id,
                body.name,
                body.local_key.get_secret_value(),
                ip=str(body.ip) if body.ip is not None else None,
                version=body.version,
            )
    except DuplicateDeviceError:
        raise HTTPException(status_code=409, detail="device already exists") from None
    logger.info("device %s added manually", device.id)
    request_scan(request)
    await load_new_devices(request)
    initial_config = await ensure_initial_config(request)
    return DeviceCreatedOut(**device_out(device).model_dump(), initial_config=initial_config)


# `:path` so that a mistyped id with a slash can be removed too.
@router.delete(
    "/devices/{device_id:path}",
    status_code=204,
    responses={
        404: {"description": "No such device, or already removed"},
        503: {"description": "No usable device store"},
    },
)
async def remove_device(
    device_id: str,
    request: Request,
    repo: Annotated[DeviceRepository, Depends(get_device_repository)],
) -> None:
    with device_store_errors_as_503():
        try:
            await asyncio.to_thread(repo.remove, device_id)
        except DeviceNotFoundError:
            raise HTTPException(status_code=404, detail="device not found") from None
    logger.info("device %s removed", device_id)
    state_store: StateStore | None = getattr(request.app.state, "state_store", None)
    if state_store is not None:
        state_store.forget(device_id)
