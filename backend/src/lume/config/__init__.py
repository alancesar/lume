"""YAML configuration of rooms and lamps."""

from lume.config.consistency import ValidationResult, validate_config
from lume.config.loader import (
    ConfigIssue,
    ConfigSchemaError,
    ConfigSyntaxError,
    parse_config,
)
from lume.config.schema import Config, Group, Lamp, Room
from lume.config.store import ConfigDecodeError, ConfigStore

__all__ = [
    "Config",
    "ConfigIssue",
    "ConfigSchemaError",
    "ConfigDecodeError",
    "ConfigStore",
    "ConfigSyntaxError",
    "Group",
    "Lamp",
    "Room",
    "ValidationResult",
    "parse_config",
    "validate_config",
]
