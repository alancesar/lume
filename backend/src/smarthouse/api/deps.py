"""Pieces shared by the API routers: the config error report and dependencies."""

from collections.abc import Sequence

from fastapi import Request
from pydantic import BaseModel

from smarthouse.config import ConfigIssue, ConfigStore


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
