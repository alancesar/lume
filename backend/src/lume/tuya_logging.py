"""Keep tinytuya's logger quiet (ADR-04).

tinytuya logs request headers, tokens, device lists and local keys at DEBUG.
Every module that imports tinytuya calls `silence_tinytuya()` right after the
import, so the guarantee holds whichever module is imported first.
"""

import logging


def silence_tinytuya() -> None:
    logging.getLogger("tinytuya").setLevel(logging.WARNING)
