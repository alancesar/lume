"""Runtime logging configuration (`lume.logging_config`)."""

import subprocess
import sys

import pytest

from lume.logging_config import build_log_config

SNIPPET = """
import logging
import uvicorn.config
from lume.logging_config import build_log_config

level = {level!r}
cfg = build_log_config(level)
uvicorn.config.Config(app=lambda s, r, w: None, log_config=cfg, log_level=level).configure_logging()

lume_log = logging.getLogger("lume.state.reconnect")
lume_log.debug("DEBUG_MSG")
lume_log.info("INFO_MSG")
lume_log.warning("WARN_MSG")
lume_log.error("ERROR_MSG")

tuya_log = logging.getLogger("tinytuya.core")
tuya_log.debug("SECRET_LEAK")
tuya_log.info("TUYA_INFO")
print("TUYA_LEVEL=" + str(logging.getLogger("tinytuya").level))
"""


@pytest.mark.parametrize("level", ["debug", "info", "warning", "error"])
def test_build_log_config_configures_lume_and_pins_tinytuya(level: str) -> None:
    cfg = build_log_config(level)  # type: ignore[arg-type]
    assert cfg["loggers"]["lume"]["level"] == level.upper()
    assert cfg["loggers"]["lume"]["propagate"] is False
    assert cfg["loggers"]["lume"]["handlers"] == ["lume"]
    assert cfg["loggers"]["tinytuya"]["level"] == "WARNING"
    assert "[%(name)s]" in cfg["formatters"]["lume"]["fmt"]


def test_build_log_config_does_not_mutate_uvicorn_default() -> None:
    import uvicorn.config

    build_log_config("debug")
    assert "lume" not in uvicorn.config.LOGGING_CONFIG["loggers"]
    assert "tinytuya" not in uvicorn.config.LOGGING_CONFIG["loggers"]


@pytest.mark.parametrize(
    ("level", "expect_debug", "expect_info", "expect_warn"),
    [
        ("debug", True, True, True),
        ("info", False, True, True),
        ("warning", False, False, True),
        ("error", False, False, False),
    ],
)
def test_uvicorn_runtime_emits_lume_logs_and_silences_tinytuya(
    level: str, expect_debug: bool, expect_info: bool, expect_warn: bool
) -> None:
    proc = subprocess.run(
        [sys.executable, "-c", SNIPPET.format(level=level)],
        capture_output=True,
        text=True,
        check=True,
        timeout=60,
    )
    assert "TUYA_LEVEL=30" in proc.stdout
    combined = proc.stdout + proc.stderr
    assert ("DEBUG_MSG" in combined) is expect_debug
    assert ("INFO_MSG" in combined) is expect_info
    assert ("WARN_MSG" in combined) is expect_warn
    assert "ERROR_MSG" in combined
    assert "[lume.state.reconnect]" in combined
    assert "SECRET_LEAK" not in combined
    assert "TUYA_INFO" not in combined
