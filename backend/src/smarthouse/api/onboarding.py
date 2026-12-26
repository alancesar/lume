"""Onboarding routes (PRD 01, sections 3 and 6; ADR-04).

``GET /onboarding/status`` answers ``{device_count, has_config, onboarded}``;
``onboarded`` is true once at least one device is stored and the YAML exists.

``POST /onboarding/import`` takes the Tuya Cloud ``{access_id, secret, region}``,
lists the account's devices once through the app's ``CloudClient`` (in its own
thread, with a deadline) and stores the lights with their keys through the ``DeviceRepository``.
The credentials live only for that call: never stored, logged or echoed. It
answers 200 ``{imported: [device], updated: [device], skipped: [{id, name, reason}],
initial_config}``. ``updated`` has the stored lamps whose key in the cloud is a different
one (paired again in the Tuya app): the new key replaces the old, and nothing else of the
device changes. The driver uses it from its next call; an offline lamp is tried again by
the ``Reconnector`` within 30 s. The skip reasons are ``invalid`` (no id; ``id`` is ``""``),
``not_a_light``, ``sub_device``, ``no_local_key`` and ``exists`` (stored already, with the
same key). Devices never carry their key. New lamps or keys also ask for a LAN scan.

Then, if there is no config file yet, it writes the initial YAML: one room
"Casa" with every stored device (manual ones too), ids slugged from the names
(see ``ensure_initial_config``). ``initial_config`` tells what happened:

- ``created``: the file was written and ``config.reloaded`` was emitted.
- ``exists``: a config file was already there; it is left untouched, no event.
- ``failed``: writing it failed (logged without content). Still 200: the
  devices above are stored; ``POST /onboarding/config`` retries, and so does a later
  import or manual add.
- ``skipped``: the repository is empty, so there is nothing to write.

``POST /onboarding/config`` (no body) only does that last step again, for a ``failed``: it
stores no device and never overwrites a file. It answers 200 ``{initial_config}`` with the
same values, ``failed`` included.

Errors:
- 422 is always a ``ConfigReport``. A bad body gives one issue per field
  (values never echoed); credentials or a region the cloud rejects give one
  issue with ``path`` ``[]`` and a fixed message.
- 502 ``{"detail": "tuya cloud request failed"}``: the cloud is unreachable, answered
  something unexpected, or reported a temporary error (busy, too many calls, quota).
- 502 also when the cloud does not answer within the runner's timeout (20 s by
  default; see ``CloudImportRunner``: the call runs in its own thread).
- 503 ``{"detail": "device store unavailable"}`` without a repository, or when the
  master key on disk is missing, too open, malformed or does not decrypt the stored
  keys (checked before the cloud call and again before storing; the log has the
  error type and the path).
- 503 ``{"detail": "cloud import unavailable"}`` without a cloud client.
- 503 ``{"detail": "cloud import in progress"}`` while an earlier cloud call (even
  one that already timed out) is still running. One that hangs is given up after a
  minute, up to a small cap; see ``CloudImportRunner``.
- 500: SQLite and file system errors are not caught; their messages carry paths only.
  ``GET /onboarding/status`` never needs the master key.
"""

import asyncio
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

from smarthouse.api.config import InitialConfig, ensure_initial_config
from smarthouse.api.deps import (
    ConfigReport,
    device_store_errors_as_503,
    fresh_device_repository,
    get_config_store,
    get_device_repository,
    report,
)
from smarthouse.api.devices import (
    DeviceOut,
    device_out,
    load_new_devices,
    not_blank,
    request_scan,
)
from smarthouse.config import ConfigIssue, ConfigStore
from smarthouse.devices import DeviceRepository
from smarthouse.onboarding import (
    CloudAuthError,
    CloudBusyError,
    CloudCredentials,
    CloudImportRunner,
    CloudUnavailableError,
    Region,
    SkippedDevice,
    import_devices,
)

REJECTED_MESSAGE = "Tuya Cloud rejected the credentials or the region"


class OnboardingStatus(BaseModel):
    device_count: int
    has_config: bool
    onboarded: bool


class ImportIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    access_id: SecretStr = Field(min_length=1, max_length=128)
    secret: SecretStr = Field(min_length=1, max_length=128)
    region: Region

    _not_blank = field_validator("access_id", "secret")(not_blank)


class SkippedOut(BaseModel):
    id: str
    name: str
    reason: str


class ImportOut(BaseModel):
    imported: list[DeviceOut]
    updated: list[DeviceOut]
    skipped: list[SkippedOut]
    initial_config: InitialConfig


class InitialConfigOut(BaseModel):
    initial_config: InitialConfig


def skipped_out(skipped: SkippedDevice) -> SkippedOut:
    return SkippedOut(id=skipped.id, name=skipped.name, reason=skipped.reason)


def get_cloud_runner(request: Request) -> CloudImportRunner:
    runner: CloudImportRunner | None = getattr(request.app.state, "cloud_runner", None)
    if runner is None:
        raise HTTPException(status_code=503, detail="cloud import unavailable")
    return runner


router = APIRouter()


@router.get(
    "/onboarding/status",
    response_model=OnboardingStatus,
    responses={503: {"description": "No device store configured"}},
)
async def onboarding_status(
    repo: Annotated[DeviceRepository, Depends(get_device_repository)],
    config_store: Annotated[ConfigStore, Depends(get_config_store)],
) -> OnboardingStatus:
    count = len(await asyncio.to_thread(repo.list))
    has_config = config_store.path.exists()
    return OnboardingStatus(
        device_count=count, has_config=has_config, onboarded=count > 0 and has_config
    )


@router.post(
    "/onboarding/import",
    response_model=ImportOut,
    responses={
        422: {"model": ConfigReport, "description": "Invalid body or rejected credentials"},
        502: {"description": "Tuya Cloud unreachable or unexpected answer"},
        503: {
            "description": "No device store or cloud client, unusable master key, "
            "or an import is running"
        },
    },
)
async def import_from_cloud(
    body: ImportIn,
    request: Request,
    repo: Annotated[DeviceRepository, Depends(get_device_repository)],
    runner: Annotated[CloudImportRunner, Depends(get_cloud_runner)],
) -> Response:
    # Before the cloud call, so an unusable key is told at once.
    with device_store_errors_as_503():
        await asyncio.to_thread(fresh_device_repository, repo)
    credentials = CloudCredentials(access_id=body.access_id, secret=body.secret, region=body.region)
    try:
        devices = await runner.fetch(credentials)
    except CloudAuthError:
        issue = ConfigIssue((), REJECTED_MESSAGE)
        return JSONResponse(report([issue], []).model_dump(), status_code=422)
    except CloudUnavailableError:
        raise HTTPException(status_code=502, detail="tuya cloud request failed") from None
    except CloudBusyError:
        raise HTTPException(status_code=503, detail="cloud import in progress") from None
    with device_store_errors_as_503():
        fresh = await asyncio.to_thread(fresh_device_repository, repo)
        result = await asyncio.to_thread(import_devices, fresh, devices)
    if result.imported or result.updated:  # a re-paired lamp may have a new IP too
        request_scan(request)
    if result.imported:
        await load_new_devices(request)
    initial_config = await ensure_initial_config(request)
    out = ImportOut(
        imported=[device_out(d) for d in result.imported],
        updated=[device_out(d) for d in result.updated],
        skipped=[skipped_out(s) for s in result.skipped],
        initial_config=initial_config,
    )
    return JSONResponse(out.model_dump(mode="json"))


@router.post(
    "/onboarding/config",
    responses={503: {"description": "No device store configured"}},
    dependencies=[Depends(get_device_repository)],
)
async def retry_initial_config(request: Request) -> InitialConfigOut:
    return InitialConfigOut(initial_config=await ensure_initial_config(request))
