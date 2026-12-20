"""The tinytuya logger stays at WARNING whichever module is imported first."""

import subprocess
import sys

import pytest

SNIPPET = """
import logging
{imports}
print(logging.getLogger("tinytuya").level)
"""


@pytest.mark.parametrize(
    "imports",
    [
        "import smarthouse.drivers.tinytuya_driver",
        "import tinytuya; import smarthouse.drivers.tinytuya_driver",
        "import smarthouse.onboarding.tinytuya_cloud",
        "import tinytuya; import smarthouse.onboarding.tinytuya_cloud",
        "import smarthouse.drivers.tinytuya_driver; import smarthouse.onboarding.tinytuya_cloud",
    ],
)
def test_tinytuya_logger_is_silenced(imports: str) -> None:
    out = subprocess.run(
        [sys.executable, "-c", SNIPPET.format(imports=imports)],
        capture_output=True,
        text=True,
        check=True,
        timeout=60,
    )
    assert out.stdout.strip() == "30"
