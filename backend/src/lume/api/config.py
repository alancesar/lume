"""Config routes (PRD 01, sections 4 and 6).

Every content problem is reported in one shape (``ConfigReport``), including
the 422 of ``GET``/``PUT``, so clients handle a single error format. The same
shape is used for every 422 under ``/api`` (see ``validation_report_response``). I/O
errors from the store are deliberately not caught: they surface as 500.
"""

import asyncio
import logging
from collections.abc import Callable, Sequence
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from lume.api.deps import (
    ConfigReport,
    get_config_store,
    report,
    validation_report_response,
)
from lume.config import ConfigDecodeError, ConfigIssue, ConfigStore, validate_config
from lume.config.initial import initial_config_text
from lume.devices import DeviceRepository
from lume.events import Event

logger = logging.getLogger(__name__)

MAX_BODY_BYTES = 64 * 1024
API_PREFIX = "/api"
CONFIG_PREFIX = "/api/config"
BAD_BODY_MESSAGE = "request body must be JSON with a 'text' string"
TOO_LARGE_MESSAGE = "request body too large (max 64 KiB)"


class ConfigText(BaseModel):
    text: str


class ConfigTextOut(BaseModel):
    text: str


def _error_response(status: int, message: str, path: Sequence[str | int] = ()) -> JSONResponse:
    issue = ConfigIssue(tuple(path), message)
    return JSONResponse(report([issue], []).model_dump(), status_code=status)


def _is_under(scope: Scope, prefix: str) -> bool:
    """True for ``prefix`` and ``prefix/*``, ignoring the ``root_path`` of the scope.

    Starlette keeps ``root_path`` inside ``scope["path"]``, so it is stripped
    (only when the path really starts with it) before matching.
    """
    path: str = scope["path"]
    root: str = scope.get("root_path", "")
    if root and path.startswith(root):
        path = path[len(root) :]
    return path == prefix or path.startswith(prefix + "/")


def _is_config_path(scope: Scope) -> bool:
    return _is_under(scope, CONFIG_PREFIX)


async def config_validation_handler(request: Request, exc: Exception) -> Response:
    assert isinstance(exc, RequestValidationError)
    if not _is_config_path(request.scope):
        if _is_under(request.scope, API_PREFIX):
            return validation_report_response(exc)
        return await request_validation_exception_handler(request, exc)
    first = exc.errors()[0] if exc.errors() else {}
    # A malformed JSON body has a character offset as loc, which is no field path.
    loc = () if first.get("type") == "json_invalid" else first.get("loc", ())[1:]
    path = [p for p in loc if isinstance(p, str | int)]
    return _error_response(422, BAD_BODY_MESSAGE, path)


class BodyLimitMiddleware:
    """Reject config request bodies above ``MAX_BODY_BYTES`` before they are parsed.

    A declared ``Content-Length`` over the cap is refused at once. Otherwise the
    body is read (at most cap + 1 bytes are kept, so chunked uploads and lying
    headers are covered) and replayed to the app.
    """

    def __init__(self, app: ASGIApp, max_bytes: int = MAX_BODY_BYTES) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not _is_config_path(scope):
            await self.app(scope, receive, send)
            return
        too_large = _error_response(413, TOO_LARGE_MESSAGE)
        declared = _content_length(scope["headers"])
        if declared is not None and declared > self.max_bytes:
            await too_large(scope, receive, send)
            return
        chunks: list[bytes] = []
        size = 0
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            body = message.get("body", b"")
            size += len(body)
            if size > self.max_bytes:
                await too_large(scope, receive, send)
                return
            chunks.append(body)
            if not message.get("more_body", False):
                break
        replay: list[Message] = [{"type": "http.request", "body": b"".join(chunks)}]

        async def replayed() -> Message:
            return replay.pop(0) if replay else await receive()

        await self.app(scope, replayed, send)


def _content_length(headers: Sequence[tuple[bytes, bytes]]) -> int | None:
    for name, value in headers:
        if name == b"content-length":
            try:
                return int(value)
            except ValueError:
                return None
    return None


def install_config_errors(app: FastAPI) -> None:
    """Wire the size cap and the config-scoped error shape into ``app``."""
    app.add_middleware(BodyLimitMiddleware)
    app.add_exception_handler(RequestValidationError, config_validation_handler)


def _known(request: Request) -> Sequence[str]:
    provider: Callable[[], Sequence[str]] = request.app.state.known_devices
    return provider()


def config_reloaded_event() -> Event:
    """No YAML and no secrets in the event; clients refetch GET /api/state."""
    return Event("config.reloaded", {"at": datetime.now(UTC).isoformat()})


InitialConfig = Literal["created", "exists", "failed", "skipped"]


async def ensure_initial_config(request: Request) -> InitialConfig:
    """Write the initial YAML (room "Casa", every stored device) if there is none.

    Runs at the end of onboarding: after a cloud import, after a manual ``POST
    /devices`` and on ``POST /onboarding/config`` (a retry). Goes through
    ``ConfigStore.create``, so it validates against the app's known devices and never
    overwrites a file. Emits ``config.reloaded`` only when the file was written. Never
    raises: a failure is logged (exception type only, no content) and answered as
    ``"failed"``, so the devices already stored are not hidden by an error.
    ``"skipped"`` means the repository is empty.
    """
    repo: DeviceRepository | None = getattr(request.app.state, "device_repository", None)
    store: ConfigStore = request.app.state.config_store
    try:
        if repo is None:
            return "skipped"
        devices = await asyncio.to_thread(repo.list)
        if not devices:
            return "skipped"
        text = initial_config_text((d.id, d.name) for d in devices)
        known = await asyncio.to_thread(lambda: list(_known(request)))
        created = await asyncio.to_thread(store.create, text, known)
    except Exception as exc:
        logger.error("initial config not written (%s)", type(exc).__name__)
        return "failed"
    if not created:
        return "exists"
    logger.info("initial config created (%d devices)", len(devices))
    request.app.state.event_bus.publish(config_reloaded_event())
    return "created"


router = APIRouter()


@router.get(
    "/config",
    response_model=ConfigTextOut,
    responses={
        404: {"description": "No config file yet"},
        422: {"model": ConfigReport, "description": "The stored file is not valid UTF-8"},
    },
)
def get_config(store: Annotated[ConfigStore, Depends(get_config_store)]) -> Response:
    try:
        text = store.read_text()
    except ConfigDecodeError as exc:
        issue = ConfigIssue((), str(exc), exc.line, exc.column)
        return JSONResponse(report([issue], []).model_dump(), status_code=422)
    if text is None:
        raise HTTPException(status_code=404, detail="config not found")
    return JSONResponse(ConfigTextOut(text=text).model_dump())


@router.post(
    "/config/validate", responses={413: {"model": ConfigReport}, 422: {"model": ConfigReport}}
)
def validate(body: ConfigText, request: Request) -> ConfigReport:
    result = validate_config(body.text, _known(request))
    return report(result.issues, result.unassigned)


@router.put("/config", responses={413: {"model": ConfigReport}, 422: {"model": ConfigReport}})
def put_config(
    body: ConfigText, request: Request, store: Annotated[ConfigStore, Depends(get_config_store)]
) -> JSONResponse:
    result = store.write(body.text, _known(request))
    body_out = report(result.issues, result.unassigned)
    if body_out.valid:
        logger.info("config saved and reloaded")
        # This route is sync, so it runs in a worker thread: hop onto the event loop.
        request.app.state.event_bus.publish_threadsafe(config_reloaded_event())
    return JSONResponse(body_out.model_dump(), status_code=200 if body_out.valid else 422)
