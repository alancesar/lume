"""YAML configuration of rooms and lamps."""

from smarthouse.config.consistency import ValidationResult, validate_config
from smarthouse.config.loader import (
    ConfigIssue,
    ConfigSchemaError,
    ConfigSyntaxError,
    parse_config,
)
from smarthouse.config.schema import Config, Lamp, Room
from smarthouse.config.store import ConfigDecodeError, ConfigStore

__all__ = [
    "Config",
    "ConfigIssue",
    "ConfigSchemaError",
    "ConfigDecodeError",
    "ConfigStore",
    "ConfigSyntaxError",
    "Lamp",
    "Room",
    "ValidationResult",
    "parse_config",
    "validate_config",
]
