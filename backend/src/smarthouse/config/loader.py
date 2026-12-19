"""Parse YAML text into a validated Config, reporting errors precisely."""

from dataclasses import dataclass

import yaml
from pydantic import ValidationError

from smarthouse.config.schema import Config


class ConfigSyntaxError(Exception):
    """The text is not valid YAML. Line and column are 1-based."""

    def __init__(self, message: str, line: int, column: int) -> None:
        super().__init__(f"{message} (line {line}, column {column})")
        self.message = message
        self.line = line
        self.column = column


@dataclass(frozen=True)
class ConfigIssue:
    """One schema problem. line/column are filled by the consistency layer."""

    path: tuple[str | int, ...]
    message: str
    line: int | None = None
    column: int | None = None


class ConfigSchemaError(Exception):
    """The YAML is well formed but does not match the schema."""

    def __init__(self, issues: list[ConfigIssue]) -> None:
        super().__init__("; ".join(_describe(i) for i in issues))
        self.issues = issues


def _describe(issue: ConfigIssue) -> str:
    where = ".".join(str(p) for p in issue.path) or "<root>"
    return f"{where}: {issue.message}"


def parse_config(text: str) -> Config:
    try:
        data = yaml.safe_load(text)
    except yaml.MarkedYAMLError as exc:
        mark = exc.problem_mark or exc.context_mark
        line, column = (mark.line + 1, mark.column + 1) if mark else (1, 1)
        message = exc.problem or exc.context or "invalid YAML"
        raise ConfigSyntaxError(message, line, column) from exc
    except yaml.YAMLError as exc:
        raise ConfigSyntaxError(str(exc), 1, 1) from exc

    if not isinstance(data, dict):
        raise ConfigSchemaError([ConfigIssue((), "document must be a mapping with 'rooms'")])

    try:
        return Config.model_validate(data)
    except ValidationError as exc:
        issues = [ConfigIssue(tuple(e["loc"]), e["msg"]) for e in exc.errors()]
        raise ConfigSchemaError(issues) from exc
