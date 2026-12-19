"""Parse YAML text into a validated Config, reporting errors precisely."""

from dataclasses import dataclass

import yaml
from pydantic import ValidationError

from smarthouse.config.positions import Positions, compose_positions
from smarthouse.config.schema import Config

_SECOND_DOC = "but found another document"


class ConfigSyntaxError(Exception):
    """The text is not valid YAML. Line and column are 1-based."""

    def __init__(self, message: str, line: int, column: int) -> None:
        super().__init__(f"{message} (line {line}, column {column})")
        self.message = message
        self.line = line
        self.column = column


@dataclass(frozen=True)
class ConfigIssue:
    """One problem; line/column are 1-based, None when the path has no position."""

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


def load_with_positions(text: str) -> tuple[Config, Positions]:
    try:
        positions = compose_positions(text)
        data = yaml.safe_load(text)
    except RecursionError as exc:
        raise ConfigSyntaxError("document is nested too deeply", 1, 1) from exc
    except yaml.MarkedYAMLError as exc:
        mark = exc.problem_mark or exc.context_mark
        line, column = (mark.line + 1, mark.column + 1) if mark else (1, 1)
        message = exc.problem or exc.context or "invalid YAML"
        if isinstance(exc, yaml.composer.ComposerError) and exc.problem == _SECOND_DOC:
            message = "multiple YAML documents are not supported"
        raise ConfigSyntaxError(message, line, column) from exc
    except yaml.YAMLError as exc:
        raise ConfigSyntaxError(str(exc), 1, 1) from exc

    if positions.duplicates:
        raise ConfigSchemaError(
            [
                ConfigIssue(
                    (*d.path, d.key),
                    f"duplicate key '{d.key}' (first at line {d.first[0]})",
                    *d.position,
                )
                for d in positions.duplicates
            ]
        )

    if not isinstance(data, dict):
        raise ConfigSchemaError([ConfigIssue((), "document must be a mapping with 'rooms'")])

    try:
        return Config.model_validate(data), positions
    except ValidationError as exc:
        issues = []
        for e in exc.errors():
            path = tuple(e["loc"])
            if e["type"] == "extra_forbidden":
                where = positions.key_position(path)
            else:
                where = positions.value_position(path)
            issues.append(ConfigIssue(path, e["msg"], *(where if where else (None, None))))
        raise ConfigSchemaError(issues) from exc


def parse_config(text: str) -> Config:
    return load_with_positions(text)[0]
