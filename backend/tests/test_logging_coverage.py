"""Operational log coverage across lifecycle, resilience, commands, discovery and onboarding."""

import asyncio
import logging
import sqlite3
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from lume.config import ConfigStore
from lume.devices import DeviceRepository
from lume.drivers import DeviceOfflineError, DriverError, LampCommand
from lume.drivers.fake import FakeDriver
from lume.drivers.resilient import ResilientDriver
from lume.events import EventBus
from lume.main import create_app
from lume.onboarding import (
    CloudAuthError,
    CloudCredentials,
    CloudDevice,
    CloudImportRunner,
    CloudUnavailableError,
)
from lume.state import StateStore
from lume.state.commands import CommandService


def test_lifespan_logs_startup_and_shutdown(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    driver = FakeDriver()
    driver.register("dev-a")
    driver.register("dev-b", online=False)
    app = create_app(
        driver,
        ConfigStore(tmp_path / "config.yaml"),
        known_devices=driver.device_ids,
    )
    with caplog.at_level(logging.INFO), TestClient(app):
        pass
    main_logs = [r.getMessage() for r in caplog.records if r.name == "lume.main"]
    assert any("1/2 lamps online" in msg for msg in main_logs)
    assert any("shutdown complete" in msg for msg in main_logs)


@pytest.mark.anyio
async def test_resilient_driver_logs_timeout_retry_at_debug(
    caplog: pytest.LogCaptureFixture,
) -> None:
    fake = FakeDriver()
    fake.register("dev-a")
    fake.hang_next("dev-a", 1)
    driver = ResilientDriver(fake, timeout=0.01, retries=1)
    with caplog.at_level(logging.DEBUG):
        await driver.apply("dev-a", LampCommand(power=True))
    resilient_records = [r for r in caplog.records if r.name == "lume.drivers.resilient"]
    assert any(
        r.levelno == logging.DEBUG and "dev-a" in r.getMessage() and "retrying" in r.getMessage()
        for r in resilient_records
    )
    assert all(r.levelno < logging.WARNING for r in resilient_records)


@pytest.mark.anyio
async def test_command_service_logs_driver_and_offline_failures_and_mark_offline_once(
    caplog: pytest.LogCaptureFixture,
) -> None:
    fake = FakeDriver()
    fake.register("dev-a")
    store = StateStore(fake, fake.device_ids)
    await store.load()
    service = CommandService(fake, store)

    # Generic DriverError (maps to HTTP 502)
    fake.fail_next("dev-a", 1)
    with caplog.at_level(logging.WARNING), pytest.raises(DriverError):
        await service.execute("dev-a", LampCommand(power=True))
    assert any(
        r.name == "lume.state.commands"
        and r.levelno == logging.WARNING
        and "dev-a" in r.getMessage()
        for r in caplog.records
    )

    caplog.clear()
    # Transition online -> offline logs once
    fake.set_online("dev-a", False)
    with caplog.at_level(logging.WARNING), pytest.raises(DeviceOfflineError):
        await service.execute("dev-a", LampCommand(power=True))
    offline_logs = [
        r
        for r in caplog.records
        if r.name == "lume.state.store" and "marked offline" in r.getMessage()
    ]
    assert len(offline_logs) == 1

    # Repeated mark_offline while already offline does not spam
    caplog.clear()
    with caplog.at_level(logging.WARNING):
        store.mark_offline("dev-a")
    assert [r for r in caplog.records if r.name == "lume.state.store"] == []

    # Generic DriverError while probing an offline lamp logs the cause too (HTTP 502)
    caplog.clear()

    async def broken_get_state(device_id: str) -> Any:
        raise DriverError(f"{device_id}: lamp rejected the request (tinytuya error 914)")

    fake.get_state = broken_get_state  # type: ignore[method-assign]
    with caplog.at_level(logging.WARNING), pytest.raises(DriverError):
        await service.execute("dev-a", LampCommand(power=True))
    assert any(
        r.name == "lume.state.commands"
        and r.levelno == logging.WARNING
        and "probing offline lamp" in r.getMessage()
        and "914" in r.getMessage()
        for r in caplog.records
    )


@pytest.mark.anyio
async def test_event_bus_logs_sse_connect_and_disconnect_at_debug(
    caplog: pytest.LogCaptureFixture,
) -> None:
    bus = EventBus()
    with caplog.at_level(logging.DEBUG):
        sub = bus.subscribe()
        bus.unsubscribe(sub)
    bus_logs = [
        r.getMessage()
        for r in caplog.records
        if r.name == "lume.events" and r.levelno == logging.DEBUG
    ]
    assert any("SSE client connected (1 active)" in msg for msg in bus_logs)
    assert any("SSE client disconnected (0 active)" in msg for msg in bus_logs)


def test_config_devices_and_onboarding_routes_log_lifecycle_events(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    repo = DeviceRepository(tmp_path / "lume.db", tmp_path / "master.key")
    store = ConfigStore(tmp_path / "config.yaml")

    class StubCloud:
        def __init__(self) -> None:
            self.error: Exception | None = None

        def fetch_devices(self, credentials: CloudCredentials) -> list[CloudDevice]:
            if self.error is not None:
                raise self.error
            return [
                CloudDevice(
                    id="dev-c",
                    name="Cloud Lamp",
                    local_key="cloud-secret-key",
                    category="dj",
                    sub=False,
                )
            ]

    cloud = StubCloud()
    app = create_app(
        FakeDriver(),
        store,
        known_devices=repo.known_devices,
        device_repository=repo,
        cloud_client=cloud,
    )
    creds = {
        "access_id": "access-id-sentinel",
        "secret": "cloud-secret-sentinel",
        "region": "us",
        "remember": True,
    }
    with caplog.at_level(logging.INFO), TestClient(app) as client:
        # Cloud auth rejection
        cloud.error = CloudAuthError()
        assert client.post("/api/onboarding/import", json=creds).status_code == 422
        # Cloud unavailable
        cloud.error = CloudUnavailableError()
        assert client.post("/api/onboarding/import", json=creds).status_code == 502
        # Cloud success + remember + initial config
        cloud.error = None
        assert client.post("/api/onboarding/import", json=creds).status_code == 200
        # Forget credentials
        assert client.delete("/api/onboarding/credentials").status_code == 204
        # Manual add & remove
        assert (
            client.post(
                "/api/devices",
                json={"id": "dev-m", "name": "Abajur", "local_key": "manual-secret-key"},
            ).status_code
            == 201
        )
        assert client.delete("/api/devices/dev-m").status_code == 204
        # PUT /config
        assert client.put("/api/config", json={"text": "rooms: []\n"}).status_code == 200

    messages = [r.getMessage() for r in caplog.records]
    assert any("rejected credentials" in m for m in messages)
    assert any("import unavailable" in m for m in messages)
    assert any("import finished" in m and "imported=1" in m for m in messages)
    assert any("credentials saved" in m for m in messages)
    assert any("credentials forgotten" in m for m in messages)
    assert any("initial config created" in m for m in messages)
    assert any("device dev-m added manually" in m for m in messages)
    assert any("device dev-m removed" in m for m in messages)
    assert any("config saved and reloaded" in m for m in messages)
    for secret in (
        "access-id-sentinel",
        "cloud-secret-sentinel",
        "cloud-secret-key",
        "manual-secret-key",
    ):
        assert secret not in caplog.text


def test_cloud_runner_logs_timeout_without_secrets(
    caplog: pytest.LogCaptureFixture,
) -> None:
    secret_val = "super-secret-cloud-9999"
    creds = CloudCredentials(
        access_id=SecretStr("access-9999"), secret=SecretStr(secret_val), region="us"
    )

    class SlowCloud:
        def fetch_devices(self, credentials: CloudCredentials) -> list[CloudDevice]:
            import time

            time.sleep(0.2)
            return []

    runner = CloudImportRunner(SlowCloud(), timeout=0.01, abandon_after=1.0)
    with caplog.at_level(logging.WARNING), pytest.raises(CloudUnavailableError):
        asyncio.run(runner.fetch(creds))
    assert any("timed out" in r.getMessage() for r in caplog.records)
    assert secret_val not in caplog.text


def test_device_repository_logs_schema_migration(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    db_path = tmp_path / "lume.db"
    # Build a v1 database
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            """
            CREATE TABLE devices (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                ip TEXT NULL,
                version TEXT NULL,
                local_key_enc BLOB NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )
        conn.execute("PRAGMA user_version = 1")
    repo = DeviceRepository(db_path, tmp_path / "master.key")
    with caplog.at_level(logging.INFO):
        assert repo.list() == []
    assert any(
        r.name == "lume.devices.repository"
        and r.levelno == logging.INFO
        and "schema v1 to v3" in r.getMessage()
        for r in caplog.records
    )
