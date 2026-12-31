"""Runtime logging configuration for `python -m lume` (ADR-04).

Uvicorn's default `LOGGING_CONFIG` configures only `uvicorn*`, leaving the
`lume` namespace without handlers (so `INFO`/`DEBUG` logs are dropped and
`WARNING`/`ERROR` fall through unformatted to Python's `lastResort`).

`build_log_config` copies Uvicorn's config and adds a `lume` logger aligned
with Uvicorn's format, while pinning `tinytuya` to `WARNING` so even
`--log-level debug` / `LUME_LOG_LEVEL=debug` can never emit keys or headers.
"""

import copy
import logging.config
from typing import Any, Literal

import uvicorn.config

LogLevel = Literal["debug", "info", "warning", "error"]
LOG_LEVELS: tuple[LogLevel, ...] = ("debug", "info", "warning", "error")


def build_log_config(level: LogLevel = "info") -> dict[str, Any]:
    """Return a `dictConfig` mapping for `uvicorn.run(log_config=...)`."""
    config: dict[str, Any] = copy.deepcopy(uvicorn.config.LOGGING_CONFIG)
    config["formatters"]["lume"] = {
        "()": "uvicorn.logging.DefaultFormatter",
        "fmt": "%(levelprefix)s [%(name)s] %(message)s",
        "use_colors": None,
    }
    config["handlers"]["lume"] = {
        "formatter": "lume",
        "class": "logging.StreamHandler",
        "stream": "ext://sys.stderr",
    }
    config["loggers"]["lume"] = {
        "handlers": ["lume"],
        "level": level.upper(),
        "propagate": False,
    }
    # Keep tinytuya quiet even when the app runs at DEBUG (ADR-04).
    config["loggers"]["tinytuya"] = {"level": "WARNING"}
    return config


def configure_logging(level: LogLevel = "info") -> dict[str, Any]:
    """Apply `build_log_config(level)` before app wiring and return it for `uvicorn.run`."""
    config = build_log_config(level)
    logging.config.dictConfig(config)
    return config
