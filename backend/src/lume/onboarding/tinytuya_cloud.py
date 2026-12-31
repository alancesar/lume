"""``CloudClient`` backed by ``tinytuya.Cloud``. Blocking: call it in a thread.

tinytuya's quirks handled here:

- With an empty key or secret it reads ``tinytuya.json`` from the working
  directory, so blank credentials are refused first and ``configFile`` points
  at ``os.devnull``.
- The constructor fetches a token and does not raise on failure; it only sets
  ``.error``. After a token failure ``getdevices()`` returns ``[]`` instead of
  an error, so a missing token is checked explicitly. Only a JSON refusal
  carries Tuya's ``msg`` (``"Cloud _gettoken() failed: 'sign invalid'"``); it
  becomes ``CloudAuthError``, or ``CloudUnavailableError`` when its code is one of
  ``TRANSIENT_CODES``. A non-JSON or empty answer (``failed: None``, e.g. a 5xx
  page) is ``CloudUnavailableError``. Tested against the real class.
- ``.error`` drops Tuya's numeric ``code``, so a subclass keeps the last one.
- When Tuya answers "token invalid" to the token request itself, tinytuya asks for
  another token, and again, until ``RecursionError`` (hundreds of requests). The same
  subclass stops at the first refusal; a token that expires later is still renewed.
- No request timeout can be passed; ``CloudImportRunner`` bounds the wait.
- Failures come back as ``{"Error": ...}`` dicts or as ``requests`` exceptions;
  both become ``CloudUnavailableError`` without the original text (``from None``).
- Cloud ``last_ip`` is the WAN address, so no IP is taken from the cloud; LAN
  discovery finds the lamp by id.
"""

import logging
import os
from typing import Any

import tinytuya

from lume.onboarding.cloud import (
    CloudAuthError,
    CloudCredentials,
    CloudDevice,
    CloudUnavailableError,
)
from lume.tuya_logging import silence_tinytuya

# tinytuya logs request headers (including the Cloud secret), the token and the
# full device list (every local_key) at DEBUG. Keep its whole logger tree at
# WARNING so a DEBUG root logger can never write them (ADR-04).
silence_tinytuya()

logger = logging.getLogger(__name__)

# Tuya's codes for "busy, too many calls or out of quota": the credentials may be
# right, and the same request can work later. Sources, Tuya's error code tables:
# https://developer.tuya.com/en/docs/cubeprivate-cloud/error-code?id=Kbrv2ex5geadd (500, 11xx)
# https://developer.tuya.com/en/docs/iot/error-code?id=K989ruxx88swc (2884xxxx)
#
# Every other code, unknown ones included, counts as a refusal (422). Most of the
# rest needs a change in the Tuya project (credentials, region, expired plan, API
# not authorized), so "check your project" helps more than "try again later". The
# code is logged, so a wrong guess can be found and added here.
TRANSIENT_CODES = frozenset(
    {
        500,  # system error
        1110,  # concurrent request over limit
        1111,  # system is busy, please retry later
        1112,  # the user is syncing in the background, please try again later
        1113,  # do not repeat the operation in a short time
        1199,  # your requests are too frequent
        28841004,  # Trial Edition quota is exhausted (it refreshes)
        28841104,  # API quota is exhausted (it refreshes)
    }
)


def _open_cloud(**kwargs: Any) -> Any:
    """A `tinytuya.Cloud` that keeps the last answer's code and never loops for a token."""

    class SafeCloud(tinytuya.Cloud):  # type: ignore[misc]
        last_code: int | None = None

        def _tuyaplatform(self, uri: str, *args: Any, **kwargs: Any) -> Any:
            if uri.startswith("token?"):
                kwargs["recursive"] = True  # "already a retry": do not renew from here
            answer = super()._tuyaplatform(uri, *args, **kwargs)
            code = answer.get("code") if isinstance(answer, dict) else None
            self.last_code = code if isinstance(code, int) else None
            return answer

    return SafeCloud(**kwargs)


class TinyTuyaCloudClient:
    def fetch_devices(self, credentials: CloudCredentials) -> list[CloudDevice]:
        access_id = credentials.access_id.get_secret_value()
        secret = credentials.secret.get_secret_value()
        if not access_id.strip() or not secret.strip():
            raise CloudAuthError()
        try:
            cloud = _open_cloud(
                apiRegion=credentials.region,
                apiKey=access_id,
                apiSecret=secret,
                configFile=os.devnull,
            )
        except Exception as exc:
            logger.warning("Tuya Cloud connection failed (%s)", type(exc).__name__)
            raise CloudUnavailableError() from None
        if not cloud.token:
            logger.warning("Tuya Cloud gave no token (code %s)", cloud.last_code)
            if _is_rejection(cloud.error) and cloud.last_code not in TRANSIENT_CODES:
                raise CloudAuthError()
            raise CloudUnavailableError()
        try:
            result = cloud.getdevices(verbose=False)
        except Exception as exc:
            logger.warning("Tuya Cloud getdevices failed (%s)", type(exc).__name__)
            raise CloudUnavailableError() from None
        if not isinstance(result, list):
            logger.warning(
                "Tuya Cloud getdevices returned unexpected payload (%s)", type(result).__name__
            )
            raise CloudUnavailableError()
        return [_device(item) for item in result]


_TOKEN_FAILED = "Cloud _gettoken() failed: "
_NO_TUYA_MESSAGE = ("None", "'no response'")


def _is_rejection(error: Any) -> bool:
    """True when Tuya answered the token request with a JSON refusal (any code)."""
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
