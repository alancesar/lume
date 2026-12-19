"""YAML configuration of rooms and lamps."""

from smarthouse.config.loader import (
    ConfigIssue,
    ConfigSchemaError,
    ConfigSyntaxError,
    parse_config,
)
from smarthouse.config.schema import Config, Lamp, Room

__all__ = [
    "Config",
    "ConfigIssue",
    "ConfigSchemaError",
    "ConfigSyntaxError",
    "Lamp",
    "Room",
    "parse_config",
]
