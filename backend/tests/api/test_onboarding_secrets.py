"""Cloud credentials and local keys never leak (ADR-04, ADR-17).

Every route is driven with sentinel values, including failures and 422s, with
DEBUG logging on the root logger. Neither the responses, the logs nor the
database files may contain a credential; local keys, and the credentials the owner
asked to remember, may only be in the database as ciphertext.
"""

import logging
from pathlib import Path
from typing import Any

import pytest
import tinytuya
from fastapi.testclient import TestClient

from smarthouse.config import ConfigStore
from smarthouse.devices import DeviceRepository
from smarthouse.drivers.fake import FakeDriver
from smarthouse.main import create_app
from smarthouse.onboarding import (
    CloudAuthError,
    CloudCredentials,
    CloudDevice,
    CloudUnavailableError,
)
from smarthouse.onboarding.tinytuya_cloud import TinyTuyaCloudClient

ACCESS_ID = "sentinel-access-id-7f3a"
SECRET = "sentinel-cloud-secret-9c1d"
KEY_A = "sentinel-key-a-1111"
KEY_MANUAL = "sentinel-key-manual-3333"
KEY_TINYTUYA = "sentinel-key-tinytuya-4444"
CREDENTIALS = (ACCESS_ID, SECRET)
KEYS = (KEY_A, KEY_MANUAL, KEY_TINYTUYA)
CREDS = {"access_id": ACCESS_ID, "secret": SECRET, "region": "eu"}


class ScriptedCloud:
    """Fails as scripted, logging the secret it was given, then returns one lamp."""

    def __init__(self) -> None:
        self.script: list[Exception | None] = []

    def fetch_devices(self, credentials: CloudCredentials) -> list[CloudDevice]:
        logging.getLogger("test.cloud").debug("fetching with %r", credentials)
        step = self.script.pop(0) if self.script else None
        if step is not None:
            raise step
        return [CloudDevice(id="dev-a", name="A", local_key=KEY_A, category="dj", sub=False)]


class StubTinyTuyaCloud:
    """Stands in for `tinytuya.Cloud`, logging secrets at DEBUG like the real one."""

    def __init__(self, **kwargs: Any) -> None:
        self.token = "token"
        self.error = None
        log = logging.getLogger("tinytuya.core.core")
        log.debug("HEADERS secret=%s client_id=%s", kwargs["apiSecret"], kwargs["apiKey"])

    def getdevices(self, **kwargs: Any) -> list[dict[str, Any]]:
        devices = [{"id": "dev-t", "name": "T", "key": KEY_TINYTUYA, "category": "dj"}]
        logging.getLogger("tinytuya.core.core").debug("Cloud response: %r", devices)
        return devices


def db_bytes(data_dir: Path) -> bytes:
    """Every SQLite file (main, journal, WAL), not the master key."""
    return b"".join(
        p.read_bytes() for p in sorted(data_dir.iterdir()) if p.name.startswith("smarthouse.db")
    )


def assert_clean(text: str, secrets: tuple[str, ...]) -> None:
    for secret in secrets:
        assert secret not in text


@pytest.mark.parametrize("adapter", ["fake", "tinytuya"])
def test_secrets_never_leak(
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
    adapter: str,
) -> None:
    caplog.set_level(logging.DEBUG)
    data_dir = tmp_path / "data"
    repo = DeviceRepository(data_dir / "smarthouse.db", data_dir / "master.key")
    scripted = ScriptedCloud()
    cloud: Any = scripted
    if adapter == "tinytuya":
        monkeypatch.setattr(tinytuya, "Cloud", StubTinyTuyaCloud)
        cloud = TinyTuyaCloudClient()
    else:
        scripted.script = [CloudAuthError(), CloudUnavailableError()]
    app = create_app(
        FakeDriver(),
        ConfigStore(tmp_path / "config.yaml"),
        known_devices=repo.known_devices,
        device_repository=repo,
        cloud_client=cloud,
    )
    bodies: list[str] = []
    with TestClient(app) as client:
        requests: list[tuple[str, str, Any]] = [
            # 422s that carry the secrets in the body
            ("post", "/api/onboarding/import", {**CREDS, "region": "mars"}),
            ("post", "/api/onboarding/import", {**CREDS, "extra": SECRET}),
            ("post", "/api/onboarding/import", {"access_id": ACCESS_ID, "secret": [SECRET]}),
            ("post", "/api/devices", {"id": "", "name": "x", "local_key": KEY_MANUAL}),
            ("post", "/api/devices", {"id": "m", "name": "x", "local_key": KEY_MANUAL * 5}),
            ("post", "/api/devices", {"id": "m", "name": "x", "local_key": [KEY_MANUAL]}),
            ("post", "/api/devices", {"id": "m", "local_key": KEY_MANUAL, "x": KEY_MANUAL}),
            # cloud failures (fake: auth then unavailable), then a successful import
            ("post", "/api/onboarding/import", CREDS),
            ("post", "/api/onboarding/import", CREDS),
            ("post", "/api/onboarding/import", CREDS),
            # manual add, then a duplicate
            ("post", "/api/devices", {"id": "dev-m", "name": "M", "local_key": KEY_MANUAL}),
            ("post", "/api/devices", {"id": "dev-m", "name": "M", "local_key": KEY_MANUAL}),
            ("get", "/api/onboarding/status", None),
        ]
        statuses = []
        for method, url, body in requests:
            response = client.request(method, url, json=body)
            statuses.append(response.status_code)
            bodies.append(response.text)
    if adapter == "fake":
        assert statuses[7:9] == [422, 502]
    assert statuses[:7] == [422] * 7
    assert statuses[-4:] == [200, 201, 409, 200]
    imported = "dev-t" if adapter == "tinytuya" else "dev-a"
    assert repo.known_devices() == [imported, "dev-m"]

    for text in bodies:
        assert_clean(text, CREDENTIALS + KEYS)
    assert_clean(caplog.text, CREDENTIALS + KEYS)
    for record in caplog.records:
        assert_clean(record.getMessage(), CREDENTIALS + KEYS)
    stored = db_bytes(data_dir)
    assert stored
    for secret in CREDENTIALS + KEYS:
        assert secret.encode() not in stored
    # The keys are stored, as ciphertext.
    assert repo.local_key_for_driver("dev-m") == KEY_MANUAL
    assert repo.local_key_for_driver(imported) in (KEY_A, KEY_TINYTUYA)


def test_remembered_credentials_never_leak(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    data_dir = tmp_path / "data"
    repo = DeviceRepository(data_dir / "smarthouse.db", data_dir / "master.key")
    cloud = ScriptedCloud()
    cloud.script = [None, CloudAuthError(), CloudUnavailableError(), None]
    app = create_app(
        FakeDriver(),
        ConfigStore(tmp_path / "config.yaml"),
        known_devices=repo.known_devices,
        device_repository=repo,
        cloud_client=cloud,
    )
    with TestClient(app) as client:
        responses = [
            client.post("/api/onboarding/import", json={**CREDS, "remember": [SECRET]}),
            client.post("/api/onboarding/import", json={**CREDS, "remember": True}),
            client.get("/api/onboarding/credentials"),
            client.post("/api/onboarding/import/saved"),
            client.post("/api/onboarding/import/saved"),
            client.post("/api/onboarding/import/saved"),
        ]
    assert [r.status_code for r in responses] == [422, 200, 200, 422, 502, 200]
    for response in responses:
        assert_clean(response.text, CREDENTIALS + KEYS)
    assert_clean(caplog.text, CREDENTIALS + KEYS)
    stored = db_bytes(data_dir)
    for secret in CREDENTIALS + KEYS:
        assert secret.encode() not in stored
    saved = repo.cloud_credentials()
    assert saved is not None and saved.secret.get_secret_value() == SECRET
