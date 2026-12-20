"""Pieces shared by the API routers: the config error report and dependencies."""

from collections.abc import Sequence

from fastapi import HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

from smarthouse.config import (
    Config,
    ConfigDecodeError,
    ConfigIssue,
    ConfigSchemaError,
    ConfigStore,
    ConfigSyntaxError,
    parse_config,
    validate_config,
)
from smarthouse.devices import DeviceRepository
from smarthouse.state import StateStore


class IssueModel(BaseModel):
    path: list[str | int]
    message: str
    line: int | None
    column: int | None


class ConfigReport(BaseModel):
    valid: bool
    issues: list[IssueModel]
    unassigned: list[str]


def report(issues: Sequence[ConfigIssue], unassigned: Sequence[str]) -> ConfigReport:
    return ConfigReport(
        valid=not issues,
        issues=[
            IssueModel(path=list(i.path), message=i.message, line=i.line, column=i.column)
            for i in issues
        ],
        unassigned=list(unassigned),
    )


def get_config_store(request: Request) -> ConfigStore:
    store: ConfigStore = request.app.state.config_store
    return store


def get_state_store(request: Request) -> StateStore:
    """The app's `StateStore`, or 503 when the app was built without one."""
    state_store: StateStore | None = getattr(request.app.state, "state_store", None)
    if state_store is None:
        raise HTTPException(status_code=503, detail="state store unavailable")
    return state_store


def get_device_repository(request: Request) -> DeviceRepository:
    """The app's `DeviceRepository`, or 503 when the app was built without one."""
    repo: DeviceRepository | None = getattr(request.app.state, "device_repository", None)
    if repo is None:
        raise HTTPException(status_code=503, detail="device store unavailable")
    return repo


def _invalid(issue: ConfigIssue) -> JSONResponse:
    return JSONResponse(report([issue], []).model_dump(), status_code=422)


def load_config(config_store: ConfigStore) -> Config | Response:
    """Read and validate the stored YAML for the state and lamp routes.

    Raises 404 ``{"detail": "config not found"}`` when there is no file and
    returns the 422 ``ConfigReport`` response when the content is invalid;
    callers must return it as is.
    """
    try:
        text = config_store.read_text()
        if text is None:
            raise HTTPException(status_code=404, detail="config not found")
        config = parse_config(text)
    except ConfigDecodeError as exc:
        return _invalid(ConfigIssue((), str(exc), exc.line, exc.column))
    except ConfigSyntaxError as exc:
        return _invalid(ConfigIssue((), exc.message, exc.line, exc.column))
    except ConfigSchemaError as exc:
        return JSONResponse(report(exc.issues, []).model_dump(), status_code=422)
    # Consistency rules (duplicate ids or devices) still apply, but a device the
    # store does not know is allowed and shown offline, so the known devices are
    # the ones the YAML itself uses and "unknown device" can never fire.
    used = [lamp.device for room in config.rooms for lamp in room.lamps]
    result = validate_config(text, used)
    if result.issues:
        return JSONResponse(report(result.issues, []).model_dump(), status_code=422)
    return config


def validation_report_response(exc: RequestValidationError) -> JSONResponse:
    """Turn FastAPI request validation errors into the single 422 shape.

    One issue per error: ``message`` is pydantic's ``msg`` and line/column are
    null. ``path`` is ``loc`` without its first segment, which is always the
    source ("body", "path", "query"), so a body field called "body" cannot be
    confused with it: ``("body", "color", "h")`` becomes ``["color", "h"]`` and
    ``("body",)`` becomes ``[]``. A malformed JSON body has a character offset
    as ``loc``, which is no field, so its path is ``[]``.
    """
    issues = []
    for error in exc.errors():
        loc = () if error.get("type") == "json_invalid" else tuple(error.get("loc", ()))[1:]
        path = tuple(p for p in loc if isinstance(p, str | int))
        issues.append(ConfigIssue(path, str(error.get("msg", "invalid request"))))
    return JSONResponse(report(issues, []).model_dump(), status_code=422)
