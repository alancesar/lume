"""Onboarding routes (PRD 01, sections 3 and 6; ADR-04, ADR-17).

``GET /onboarding/status`` answers ``{device_count, has_config, onboarded}``;
``onboarded`` is true once at least one device is stored and the YAML exists.

``POST /onboarding/import`` takes the Tuya Cloud ``{access_id, secret, region}``,
lists the account's devices once through the app's ``CloudClient`` (in its own
thread, with a deadline) and stores the lights with their keys through the ``DeviceRepository``.
The credentials are never logged or echoed, and live only for that call unless the body
has ``remember: true`` (false by default): then, once the cloud accepts them, they are
stored encrypted with the master key, replacing the ones saved before. An import without
``remember`` leaves the saved ones alone. It answers
200 ``{imported: [device], updated: [device], skipped: [{id, name, reason}],
initial_config}``. ``updated`` has the stored lamps whose key in the cloud is a different
one (paired again in the Tuya app): the new key replaces the old, and nothing else of the
device changes. The driver uses it from its next call; an offline lamp is tried again by
the ``Reconnector`` within 30 s. The skip reasons are ``invalid`` (no id; ``id`` is ``""``),
``not_a_light``, ``sub_device``, ``no_local_key`` and ``exists`` (stored already, with the
same key). Devices never carry their key. New lamps or keys also ask for a LAN scan.

``POST /onboarding/import/saved`` (no body) does the same import with the saved
credentials; 404 ``{"detail": "no saved credentials"}`` without any. A rejection by the
cloud keeps them saved: it may be a problem of the Tuya project, not of the credentials.

``GET /onboarding/credentials`` answers ``{saved, region}`` (``region`` null when nothing
is saved), never the Access ID or the Secret. ``DELETE /onboarding/credentials`` erases
them and answers 204, also when there were none. Neither needs the master key.

After an import, if there is no config file yet, it writes the initial YAML: one room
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
import logging
from typing import Annotated, Any, cast

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

from lume.api.config import InitialConfig, ensure_initial_config
from lume.api.deps import (
    ConfigReport,
    device_store_errors_as_503,
    fresh_device_repository,
    get_config_store,
    get_device_repository,
    report,
)
from lume.api.devices import (
    DeviceOut,
    device_out,
    load_new_devices,
    not_blank,
    request_scan,
)
from lume.config import ConfigIssue, ConfigStore
from lume.devices import DeviceRepository, SavedCloudCredentials
from lume.onboarding import (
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

logger = logging.getLogger(__name__)


class OnboardingStatus(BaseModel):
    device_count: int
    has_config: bool
    onboarded: bool


class ImportIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    access_id: SecretStr = Field(min_length=1, max_length=128)
    secret: SecretStr = Field(min_length=1, max_length=128)
    region: Region
    remember: bool = False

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


class SavedCredentialsOut(BaseModel):
    """What the owner may see of the saved credentials: deliberately no secret."""

    saved: bool
    region: Region | None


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


IMPORT_RESPONSES: dict[int | str, dict[str, Any]] = {
    422: {"model": ConfigReport, "description": "Invalid body or rejected credentials"},
    502: {"description": "Tuya Cloud unreachable or unexpected answer"},
    503: {
        "description": "No device store or cloud client, unusable master key, "
        "or an import is running"
    },
}


async def _import(
    request: Request,
    repo: DeviceRepository,
    runner: CloudImportRunner,
    credentials: CloudCredentials,
    *,
    remember: bool,
) -> Response:
    try:
        devices = await runner.fetch(credentials)
    except CloudAuthError:
        logger.warning("Tuya Cloud rejected credentials (region=%s)", credentials.region)
        issue = ConfigIssue((), REJECTED_MESSAGE)
        return JSONResponse(report([issue], []).model_dump(), status_code=422)
    except CloudUnavailableError:
        logger.warning("Tuya Cloud import unavailable (region=%s)", credentials.region)
        raise HTTPException(status_code=502, detail="tuya cloud request failed") from None
    except CloudBusyError:
        logger.warning("Tuya Cloud import refused: another import is in progress")
        raise HTTPException(status_code=503, detail="cloud import in progress") from None
    with device_store_errors_as_503():
        fresh = await asyncio.to_thread(fresh_device_repository, repo)
        if remember:
            saved = SavedCloudCredentials(
                access_id=credentials.access_id,
                secret=credentials.secret,
                region=credentials.region,
            )
            await asyncio.to_thread(fresh.save_cloud_credentials, saved)
            logger.info("Tuya Cloud credentials saved (region=%s)", credentials.region)
        result = await asyncio.to_thread(import_devices, fresh, devices)
    logger.info(
        "Tuya Cloud import finished (region=%s, imported=%d, updated=%d, skipped=%d)",
        credentials.region,
        len(result.imported),
        len(result.updated),
        len(result.skipped),
    )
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


@router.post("/onboarding/import", response_model=ImportOut, responses=IMPORT_RESPONSES)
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
    return await _import(request, repo, runner, credentials, remember=body.remember)


@router.post(
    "/onboarding/import/saved",
    response_model=ImportOut,
    responses={**IMPORT_RESPONSES, 404: {"description": "No saved credentials"}},
)
async def import_with_saved_credentials(
    request: Request,
    repo: Annotated[DeviceRepository, Depends(get_device_repository)],
    runner: Annotated[CloudImportRunner, Depends(get_cloud_runner)],
) -> Response:
    with device_store_errors_as_503():
        fresh = await asyncio.to_thread(fresh_device_repository, repo)
        saved = await asyncio.to_thread(fresh.cloud_credentials)
    if saved is None:
        raise HTTPException(status_code=404, detail="no saved credentials")
    credentials = CloudCredentials(
        access_id=saved.access_id, secret=saved.secret, region=cast(Region, saved.region)
    )
    return await _import(request, repo, runner, credentials, remember=False)


@router.get(
    "/onboarding/credentials",
    responses={503: {"description": "No usable device store"}},
)
async def saved_credentials(
    repo: Annotated[DeviceRepository, Depends(get_device_repository)],
) -> SavedCredentialsOut:
    with device_store_errors_as_503():
        region = await asyncio.to_thread(repo.cloud_credentials_region)
    return SavedCredentialsOut(saved=region is not None, region=cast(Region | None, region))


@router.delete(
    "/onboarding/credentials",
    status_code=204,
    responses={503: {"description": "No usable device store"}},
)
async def forget_credentials(
    repo: Annotated[DeviceRepository, Depends(get_device_repository)],
) -> None:
    with device_store_errors_as_503():
        await asyncio.to_thread(repo.forget_cloud_credentials)
    logger.info("Tuya Cloud credentials forgotten")


@router.post(
    "/onboarding/config",
    responses={503: {"description": "No device store configured"}},
    dependencies=[Depends(get_device_repository)],
)
async def retry_initial_config(request: Request) -> InitialConfigOut:
    return InitialConfigOut(initial_config=await ensure_initial_config(request))
