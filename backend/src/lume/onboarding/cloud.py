"""The Tuya Cloud client seam used by onboarding (PRD 01, section 3; ADR-04).

Credentials travel per call in ``CloudCredentials`` (``SecretStr`` fields, so
their repr is masked) and are never stored by a client; only the import route may
remember them, when asked to (ADR-17). A client returns
``CloudDevice`` values, whose repr omits the ``local_key``, and raises only
``CloudAuthError`` or ``CloudUnavailableError``, with fixed messages that never
carry a credential, a key or the library's text.
"""

from dataclasses import dataclass, field
from typing import Literal, Protocol

from pydantic import SecretStr

# Regions known to tinytuya; anything else would silently fall back to China.
Region = Literal["cn", "us", "us-e", "eu", "eu-w", "in", "sg"]


@dataclass(frozen=True)
class CloudCredentials:
    access_id: SecretStr
    secret: SecretStr
    region: Region


@dataclass(frozen=True)
class CloudDevice:
    """A device as listed by the cloud. ``category`` is Tuya's (``dj`` = light).

    A malformed cloud entry is kept with an empty ``id`` so it can be reported.
    """

    id: str
    name: str
    local_key: str = field(repr=False)
    category: str | None
    sub: bool


class CloudError(Exception):
    """Base error of a cloud client."""


class CloudAuthError(CloudError):
    def __init__(self) -> None:
        super().__init__("tuya cloud rejected the credentials or region")


class CloudUnavailableError(CloudError):
    def __init__(self) -> None:
        super().__init__("tuya cloud request failed")


class CloudBusyError(CloudError):
    def __init__(self) -> None:
        super().__init__("a tuya cloud import is already running")


class CloudClient(Protocol):
    def fetch_devices(self, credentials: CloudCredentials) -> list[CloudDevice]:
        """List the account's devices with their local keys. Blocking."""
        ...
