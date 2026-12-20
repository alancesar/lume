"""``CloudClient`` backed by ``tinytuya.Cloud``. Blocking: call it in a thread.

tinytuya's quirks handled here:

- With an empty key or secret it reads ``tinytuya.json`` from the working
  directory, so blank credentials are refused first and ``configFile`` points
  at ``os.devnull``.
- The constructor fetches a token and does not raise on failure; it only sets
  ``.error``. After a token failure ``getdevices()`` returns ``[]`` instead of
  an error, so a missing token is checked explicitly. Only a JSON rejection
  carries Tuya's ``msg`` (``"Cloud _gettoken() failed: 'sign invalid'"``) and
  becomes ``CloudAuthError``; a non-JSON or empty answer (``failed: None``, e.g.
  a 5xx page) is ``CloudUnavailableError``. Tested against the real class.
- No request timeout can be passed; ``CloudImportRunner`` bounds the wait.
- Failures come back as ``{"Error": ...}`` dicts or as ``requests`` exceptions;
  both become ``CloudUnavailableError`` without the original text (``from None``).
- Cloud ``last_ip`` is the WAN address, so no IP is taken from the cloud; LAN
  discovery finds the lamp by id.
"""

import os
from typing import Any

import tinytuya

from smarthouse.onboarding.cloud import (
    CloudAuthError,
    CloudCredentials,
    CloudDevice,
    CloudUnavailableError,
)
from smarthouse.tuya_logging import silence_tinytuya

# tinytuya logs request headers (including the Cloud secret), the token and the
# full device list (every local_key) at DEBUG. Keep its whole logger tree at
# WARNING so a DEBUG root logger can never write them (ADR-04).
silence_tinytuya()


class TinyTuyaCloudClient:
    def fetch_devices(self, credentials: CloudCredentials) -> list[CloudDevice]:
        access_id = credentials.access_id.get_secret_value()
        secret = credentials.secret.get_secret_value()
        if not access_id.strip() or not secret.strip():
            raise CloudAuthError()
        try:
            cloud = tinytuya.Cloud(
                apiRegion=credentials.region,
                apiKey=access_id,
                apiSecret=secret,
                configFile=os.devnull,
            )
        except Exception:
            raise CloudUnavailableError() from None
        if not cloud.token:
            raise CloudAuthError() if _is_rejection(cloud.error) else CloudUnavailableError()
        try:
            result = cloud.getdevices(verbose=False)
        except Exception:
            raise CloudUnavailableError() from None
        if not isinstance(result, list):
            raise CloudUnavailableError()
        return [_device(item) for item in result]


_TOKEN_FAILED = "Cloud _gettoken() failed: "
_NO_TUYA_MESSAGE = ("None", "'no response'")


def _is_rejection(error: Any) -> bool:
    """True when Tuya answered the token request with a JSON refusal."""
    payload = error.get("Payload") if isinstance(error, dict) else None
    if not isinstance(payload, str) or not payload.startswith(_TOKEN_FAILED):
        return False
    return payload.removeprefix(_TOKEN_FAILED) not in _NO_TUYA_MESSAGE


def _device(item: Any) -> CloudDevice:
    """Map one entry; a malformed one keeps an empty id so it is reported."""
    if not isinstance(item, dict):
        return CloudDevice(id="", name="", local_key="", category=None, sub=False)
    device_id = item.get("id")
    if not isinstance(device_id, str):
        device_id = ""
    name, key, category = item.get("name"), item.get("key"), item.get("category")
    return CloudDevice(
        id=device_id,
        name=name if isinstance(name, str) else "",
        local_key=key if isinstance(key, str) else "",
        category=category if isinstance(category, str) else None,
        sub=bool(item.get("sub")),
    )
