"""Config routes (PRD 01, sections 4 and 6).

Every content problem is reported in one shape (``ConfigReport``), including
the 422 of ``GET``/``PUT``, so clients handle a single error format. I/O
errors from the store are deliberately not caught: they surface as 500.
"""

from collections.abc import Callable, Sequence
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from smarthouse.config import ConfigDecodeError, ConfigIssue, ConfigStore, validate_config

MAX_TEXT_LENGTH = 256 * 1024


class ConfigText(BaseModel):
    text: Annotated[str, Field(max_length=MAX_TEXT_LENGTH)]


class IssueModel(BaseModel):
    path: list[str | int]
    message: str
    line: int | None
    column: int | None


class ConfigReport(BaseModel):
    valid: bool
    issues: list[IssueModel]
    unassigned: list[str]


def _report(issues: Sequence[ConfigIssue], unassigned: Sequence[str]) -> ConfigReport:
    return ConfigReport(
        valid=not issues,
        issues=[
            IssueModel(path=list(i.path), message=i.message, line=i.line, column=i.column)
            for i in issues
        ],
        unassigned=list(unassigned),
    )


def _store(request: Request) -> ConfigStore:
    store: ConfigStore = request.app.state.config_store
    return store


def _known(request: Request) -> Sequence[str]:
    provider: Callable[[], Sequence[str]] = request.app.state.known_devices
    return provider()


router = APIRouter()


@router.get("/config", responses={404: {}, 422: {"model": ConfigReport}})
def get_config(store: Annotated[ConfigStore, Depends(_store)]) -> JSONResponse:
    try:
        text = store.read_text()
    except ConfigDecodeError as exc:
        issue = ConfigIssue((), str(exc), exc.line, exc.column)
        return JSONResponse(_report([issue], []).model_dump(), status_code=422)
    if text is None:
        raise HTTPException(status_code=404, detail="config not found")
    return JSONResponse({"text": text})


@router.post("/config/validate")
def validate(body: ConfigText, request: Request) -> ConfigReport:
    result = validate_config(body.text, _known(request))
    return _report(result.issues, result.unassigned)


@router.put("/config", responses={422: {"model": ConfigReport}})
def put_config(
    body: ConfigText, request: Request, store: Annotated[ConfigStore, Depends(_store)]
) -> JSONResponse:
    result = store.write(body.text, _known(request))
    report = _report(result.issues, result.unassigned)
    return JSONResponse(report.model_dump(), status_code=200 if report.valid else 422)
