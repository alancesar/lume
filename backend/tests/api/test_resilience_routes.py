"""Timeout, retry and background reconnect, seen through the API (ADR-03)."""

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from smarthouse.config import ConfigStore
from smarthouse.demo import OFFLINE_DEMO_LAMP_ID, seed_demo_lamps
from smarthouse.drivers.fake import FakeDriver
from smarthouse.main import create_app

YAML = """\
rooms:
  - id: living
    name: Living
    lamps:
      - id: ceiling
        name: Ceiling
        device: dev-a
      - id: floor
        name: Floor
        device: dev-b
"""

TIMEOUT = 0.01


@pytest.fixture
def driver() -> FakeDriver:
    fake = FakeDriver()
    for device in ("dev-a", "dev-b"):
        fake.register(device)
    return fake


@pytest.fixture
def store(tmp_path: Path) -> ConfigStore:
    s = ConfigStore(tmp_path / "config.yaml")
    s.path.write_text(YAML)
    return s


@pytest.fixture
def client(driver: FakeDriver, store: ConfigStore) -> Any:
    app = create_app(
        driver, store, known_devices=lambda: driver.device_ids(), driver_timeout=TIMEOUT
    )
    with TestClient(app) as c:
        yield c


def lamp(client: TestClient, lamp_id: str) -> dict[str, Any]:
    rooms = client.get("/api/state").json()["rooms"]
    found: dict[str, Any] = {x["id"]: x for r in rooms for x in r["lamps"]}[lamp_id]
    return found


def test_one_timeout_is_retried_transparently(client: TestClient, driver: FakeDriver) -> None:
    driver.hang_next("dev-a", 1)
    response = client.post("/api/lamps/ceiling/command", json={"power": True})
    assert response.status_code == 200
    assert response.json()["power"] is True


def test_two_timeouts_answer_409_and_mark_the_lamp_offline(
    client: TestClient, driver: FakeDriver
) -> None:
    driver.hang_next("dev-a", 2)
    response = client.post("/api/lamps/ceiling/command", json={"power": True})
    assert response.status_code == 409
    assert response.json() == {"detail": "lamp offline"}
    assert lamp(client, "ceiling")["online"] is False


def test_room_reports_a_timed_out_lamp_as_offline(client: TestClient, driver: FakeDriver) -> None:
    driver.hang_next("dev-a", 2)
    response = client.post("/api/rooms/living/command", json={"power": True})
    assert response.status_code == 200
    body = response.json()
    assert body["skipped_offline"] == ["ceiling"]
    assert body["failed"] == []
    assert {x["id"]: x["power"] for x in body["room"]["lamps"]} == {
        "ceiling": False,
        "floor": True,
    }


def test_room_where_every_lamp_times_out_is_409(client: TestClient, driver: FakeDriver) -> None:
    driver.hang_next("dev-a", 2)
    driver.hang_next("dev-b", 2)
    response = client.post("/api/rooms/living/command", json={"power": True})
    assert response.status_code == 409
    assert response.json() == {"detail": "room offline"}


def test_generic_driver_error_is_502_and_not_retried(
    client: TestClient, driver: FakeDriver
) -> None:
    driver.fail_next("dev-a", 5)
    response = client.post("/api/lamps/ceiling/command", json={"power": True})
    assert response.status_code == 502
    assert response.json() == {"detail": "lamp command failed"}
    assert lamp(client, "ceiling")["online"] is True
    assert driver._failures["dev-a"] == 4  # exactly one attempt reached the driver


@asynccontextmanager
async def running(app: FastAPI) -> AsyncIterator[FastAPI]:
    async with app.router.lifespan_context(app):
        yield app


class Ticks:
    """A `sleep` that returns only when the test releases a tick."""

    def __init__(self) -> None:
        self._queue: asyncio.Queue[None] = asyncio.Queue()

    async def sleep(self, _: float) -> None:
        await self._queue.get()

    def release(self, n: int = 1) -> None:
        for _ in range(n):
            self._queue.put_nowait(None)


@pytest.mark.anyio
async def test_supervisor_brings_a_lamp_back_and_emits_lamp_online(
    driver: FakeDriver, store: ConfigStore
) -> None:
    driver.set_online("dev-b", False)
    ticks = Ticks()
    app = create_app(
        driver, store, known_devices=lambda: driver.device_ids(), reconnect_sleep=ticks.sleep
    )
    async with running(app):
        sub = app.state.event_bus.subscribe()
        assert app.state.state_store.get("dev-b").online is False
        driver.set_online("dev-b", True)
        ticks.release(2)
        names = []
        for _ in range(2):
            event = await asyncio.wait_for(sub.get(), 2)
            assert event is not None
            names.append((event.name, event.data["id"]))
        assert names == [("lamp.online", "floor"), ("lamp.updated", "floor")]
        assert app.state.state_store.get("dev-b").online is True
        task = app.state.reconnect_task
        assert not task.done()
    assert task.done()  # cancelled cleanly on shutdown


@pytest.mark.anyio
async def test_fake_mode_offline_demo_lamp_stays_offline_quietly(
    store: ConfigStore, caplog: pytest.LogCaptureFixture
) -> None:
    driver = FakeDriver()
    seed_demo_lamps(driver)
    ticks = Ticks()
    app = create_app(driver, store, known_devices=driver.device_ids, reconnect_sleep=ticks.sleep)
    with caplog.at_level(logging.INFO):
        async with running(app):
            ticks.release(100)
            for _ in range(200):
                await asyncio.sleep(0)
            assert app.state.state_store.get(OFFLINE_DEMO_LAMP_ID).online is False
    # the single startup warning of `StateStore.load` is expected; the supervisor adds none
    noisy = [
        r for r in caplog.records if r.name.endswith("reconnect") and r.levelno >= logging.INFO
    ]
    assert noisy == []
