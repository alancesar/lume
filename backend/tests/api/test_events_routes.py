"""GET /api/events, exercised at ASGI level.

An infinite stream cannot be read with `TestClient`, so these tests call the app
directly inside the test's event loop and run its lifespan by hand. Everything is
deterministic: reads wait on queues (with a generous safety timeout), and "no
event" is checked by publishing a marker and seeing it arrive first.
"""

import asyncio
import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI

from smarthouse.config import ConfigStore
from smarthouse.drivers import LampState
from smarthouse.drivers.fake import FakeDriver
from smarthouse.events import Event
from smarthouse.main import create_app

pytestmark = pytest.mark.anyio

YAML = """\
rooms:
  - id: living
    name: Living
    icon: sofa
    lamps:
      - id: ceiling
        name: Ceiling
        device: dev-a
      - id: floor
        name: Floor
        device: dev-b
  - id: other
    name: Other
    lamps:
      - id: desk
        name: Desk
        device: dev-c
"""

LAMP_KEYS = {
    "id", "name", "online", "power", "brightness", "color_temp", "color", "mode",
    "supports_color", "supports_color_temp", "last_color",
}  # fmt: skip
TIMEOUT = 2.0


class Conn:
    """One in-flight ASGI HTTP call whose body can be read chunk by chunk."""

    def __init__(self, app: FastAPI, method: str, path: str, body: bytes = b"") -> None:
        self.status = 0
        self.headers: dict[str, str] = {}
        self._chunks: asyncio.Queue[str | None] = asyncio.Queue()
        self._started = asyncio.Event()
        self._gone = asyncio.Event()
        self._flowing = asyncio.Event()
        self._flowing.set()
        self._body = body
        self._body_sent = False
        headers = [(b"content-type", b"application/json")] if body else []
        headers.append((b"content-length", str(len(body)).encode()))
        scope = {
            "type": "http",
            "asgi": {"version": "3.0", "spec_version": "2.3"},
            "http_version": "1.1",
            "method": method,
            "scheme": "http",
            "path": path,
            "raw_path": path.encode(),
            "root_path": "",
            "query_string": b"",
            "headers": headers,
            "server": ("test", 80),
            "client": ("test", 1),
        }
        self.task = asyncio.ensure_future(app(scope, self._receive, self._send))  # type: ignore[arg-type]

    async def _receive(self) -> dict[str, Any]:
        if not self._body_sent:
            self._body_sent = True
            return {"type": "http.request", "body": self._body, "more_body": False}
        await self._gone.wait()
        return {"type": "http.disconnect"}

    def stall(self) -> None:
        """Make the next `send` block, like a client that stopped reading."""
        self._flowing.clear()

    def resume(self) -> None:
        self._flowing.set()

    async def _send(self, message: dict[str, Any]) -> None:
        await self._flowing.wait()
        if message["type"] == "http.response.start":
            self.status = message["status"]
            self.headers = {k.decode(): v.decode() for k, v in message["headers"]}
            self._started.set()
        elif message["type"] == "http.response.body":
            if message.get("body"):
                self._chunks.put_nowait(message["body"].decode())
            if not message.get("more_body", False):
                self._chunks.put_nowait(None)

    async def started(self) -> "Conn":
        await asyncio.wait_for(self._started.wait(), TIMEOUT)
        return self

    async def next_chunk(self) -> str | None:
        return await asyncio.wait_for(self._chunks.get(), TIMEOUT)

    async def next_event(self) -> tuple[str, dict[str, Any]]:
        """Next ``event:``/``data:`` frame, skipping comments and ``retry:``."""
        while True:
            chunk = await self.next_chunk()
            assert chunk is not None, "stream ended"
            if chunk.startswith("event: "):
                head, data, blank = chunk.split("\n", 2)
                assert blank == "\n"
                assert data.startswith("data: ")
                return head[len("event: ") :], json.loads(data[len("data: ") :])

    async def json(self) -> Any:
        parts = []
        while (chunk := await self.next_chunk()) is not None:
            parts.append(chunk)
        return json.loads("".join(parts))

    async def disconnect(self) -> None:
        self._gone.set()
        await asyncio.wait_for(self.task, TIMEOUT)


async def call(app: FastAPI, method: str, path: str, body: Any = None) -> tuple[int, Any]:
    raw = b"" if body is None else json.dumps(body).encode()
    conn = await Conn(app, method, path, raw).started()
    payload = await conn.json()
    await asyncio.wait_for(conn.task, TIMEOUT)
    return conn.status, payload


@pytest.fixture
def driver() -> FakeDriver:
    fake = FakeDriver()
    for device in ("dev-a", "dev-b", "dev-c", "dev-hidden"):
        fake.register(device)
    return fake


@pytest.fixture
def store(tmp_path: Path) -> ConfigStore:
    (tmp_path / "config.yaml").write_text(YAML)
    return ConfigStore(tmp_path / "config.yaml")


@asynccontextmanager
async def running(app: FastAPI) -> AsyncIterator[FastAPI]:
    async with app.router.lifespan_context(app):
        yield app


def make_app(driver: FakeDriver, store: ConfigStore, **kwargs: Any) -> FastAPI:
    return create_app(driver, store, known_devices=lambda: driver.device_ids(), **kwargs)


async def open_events(app: FastAPI) -> Conn:
    conn = await Conn(app, "GET", "/api/events").started()
    assert await conn.next_chunk() == "retry: 3000\n\n: connected\n\n"
    return conn


async def expect_next(conn: Conn, app: FastAPI, name: str) -> dict[str, Any]:
    """Assert that the next event is `name`, proving nothing else came before."""
    got, data = await conn.next_event()
    assert got == name
    return data


async def assert_quiet(conn: Conn, app: FastAPI) -> None:
    """Nothing pending: a marker published now must be the next event."""
    app.state.event_bus.publish(Event("marker", {}))
    assert (await conn.next_event())[0] == "marker"


async def test_stream_headers_and_connected_preamble(
    driver: FakeDriver, store: ConfigStore
) -> None:
    async with running(make_app(driver, store)) as app:
        conn = await Conn(app, "GET", "/api/events").started()
        assert conn.status == 200
        assert conn.headers["content-type"].startswith("text/event-stream")
        assert conn.headers["cache-control"] == "no-cache"
        assert conn.headers["x-accel-buffering"] == "no"
        assert await conn.next_chunk() == "retry: 3000\n\n: connected\n\n"
        await conn.disconnect()


async def test_stream_is_unchanged_with_the_spa_enabled(
    driver: FakeDriver, store: ConfigStore, tmp_path: Path
) -> None:
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<!doctype html>")
    async with running(make_app(driver, store, frontend_dist=dist)) as app:
        conn = await Conn(app, "GET", "/api/events").started()
        assert conn.status == 200
        assert conn.headers["content-type"].startswith("text/event-stream")
        assert conn.headers["cache-control"] == "no-cache"
        assert await conn.next_chunk() == "retry: 3000\n\n: connected\n\n"
        status, _ = await call(app, "POST", "/api/lamps/ceiling/command", {"power": True})
        assert status == 200
        await expect_next(conn, app, "lamp.updated")
        await conn.disconnect()


async def test_keepalive_comments_are_sent_when_idle(
    driver: FakeDriver, store: ConfigStore
) -> None:
    async with running(make_app(driver, store, sse_keepalive=0.01)) as app:
        conn = await open_events(app)
        assert await conn.next_chunk() == ": keep-alive\n\n"
        await conn.disconnect()


async def test_missing_state_store_is_503(driver: FakeDriver, store: ConfigStore) -> None:
    app = make_app(driver, store)
    del app.state.state_store
    async with running(app):
        conn = await Conn(app, "GET", "/api/events").started()
        assert conn.status == 503
        await conn.disconnect()


async def test_lamp_command_emits_lamp_updated_with_the_state_lamp_shape(
    driver: FakeDriver, store: ConfigStore
) -> None:
    async with running(make_app(driver, store)) as app:
        conn = await open_events(app)
        status, lamp = await call(
            app, "POST", "/api/lamps/ceiling/command", {"power": True, "brightness": 50}
        )
        assert status == 200
        data = await expect_next(conn, app, "lamp.updated")
        assert set(data) == LAMP_KEYS
        assert data == lamp
        assert data["supports_color"] is True
        assert (data["id"], data["name"], data["power"], data["brightness"]) == (
            "ceiling",
            "Ceiling",
            True,
            50,
        )
        _, state = await call(app, "GET", "/api/state")
        assert data in [x for r in state["rooms"] for x in r["lamps"]]
        # a pure command does not flip online, so no lamp.online
        await assert_quiet(conn, app)
        await conn.disconnect()


async def test_color_is_serialized_like_the_state_route(
    driver: FakeDriver, store: ConfigStore
) -> None:
    async with running(make_app(driver, store)) as app:
        conn = await open_events(app)
        body = {"power": True, "color": {"h": 120, "s": 50}}
        await call(app, "POST", "/api/lamps/floor/command", body)
        data = await expect_next(conn, app, "lamp.updated")
        assert data["color"] == {"h": 120, "s": 50}
        assert data["mode"] == "color"
        await conn.disconnect()


async def test_lamp_without_color_emits_supports_color_false(
    driver: FakeDriver, store: ConfigStore
) -> None:
    driver.register("dev-b", supports_color=False)
    async with running(make_app(driver, store)) as app:
        conn = await open_events(app)
        status, _ = await call(app, "POST", "/api/lamps/floor/command", {"power": True})
        assert status == 200
        data = await expect_next(conn, app, "lamp.updated")
        assert (data["id"], data["supports_color"]) == ("floor", False)
        await conn.disconnect()


async def test_room_command_emits_one_update_per_changed_lamp(
    driver: FakeDriver, store: ConfigStore
) -> None:
    async with running(make_app(driver, store)) as app:
        conn = await open_events(app)
        status, _ = await call(app, "POST", "/api/rooms/living/command", {"power": True})
        assert status == 200
        first = await expect_next(conn, app, "lamp.updated")
        second = await expect_next(conn, app, "lamp.updated")
        assert {first["id"], second["id"]} == {"ceiling", "floor"}
        assert first["power"] is True and second["power"] is True
        await assert_quiet(conn, app)
        await conn.disconnect()


async def test_unchanged_state_emits_nothing(driver: FakeDriver, store: ConfigStore) -> None:
    async with running(make_app(driver, store)) as app:
        await call(app, "POST", "/api/lamps/ceiling/command", {"power": False})
        conn = await open_events(app)
        await call(app, "POST", "/api/lamps/ceiling/command", {"power": False})
        await assert_quiet(conn, app)
        await conn.disconnect()


async def test_going_offline_emits_lamp_online_then_lamp_updated(
    driver: FakeDriver, store: ConfigStore
) -> None:
    async with running(make_app(driver, store)) as app:
        conn = await open_events(app)
        app.state.state_store.mark_offline("dev-b")
        assert await expect_next(conn, app, "lamp.online") == {"id": "floor", "online": False}
        updated = await expect_next(conn, app, "lamp.updated")
        assert updated["id"] == "floor" and updated["online"] is False
        assert set(updated) == LAMP_KEYS
        await assert_quiet(conn, app)
        await conn.disconnect()


async def test_recovery_emits_lamp_online_true(driver: FakeDriver, store: ConfigStore) -> None:
    async with running(make_app(driver, store)) as app:
        state_store = app.state.state_store
        state_store.mark_offline("dev-b")
        conn = await open_events(app)
        state_store.record("dev-b", replace_online(state_store.get("dev-b")))
        assert await expect_next(conn, app, "lamp.online") == {"id": "floor", "online": True}
        assert (await expect_next(conn, app, "lamp.updated"))["online"] is True
        await conn.disconnect()


async def test_load_that_finds_a_lamp_offline_emits_lamp_online(
    driver: FakeDriver, store: ConfigStore
) -> None:
    async with running(make_app(driver, store)) as app:
        conn = await open_events(app)
        driver.set_online("dev-a", False)
        await app.state.state_store.load()
        assert await expect_next(conn, app, "lamp.online") == {"id": "ceiling", "online": False}
        await conn.disconnect()


async def test_device_outside_the_yaml_emits_nothing(
    driver: FakeDriver, store: ConfigStore
) -> None:
    async with running(make_app(driver, store)) as app:
        conn = await open_events(app)
        app.state.state_store.mark_offline("dev-hidden")
        await assert_quiet(conn, app)
        await conn.disconnect()


async def test_missing_or_invalid_config_emits_nothing_and_does_not_break_the_store(
    driver: FakeDriver, store: ConfigStore, tmp_path: Path
) -> None:
    async with running(make_app(driver, store)) as app:
        conn = await open_events(app)
        path = tmp_path / "config.yaml"
        path.write_text("rooms: [not valid")
        app.state.state_store.mark_offline("dev-a")
        await assert_quiet(conn, app)
        path.unlink()
        app.state.state_store.mark_offline("dev-b")
        await assert_quiet(conn, app)
        path.write_text(YAML)
        app.state.state_store.mark_offline("dev-c")
        assert (await expect_next(conn, app, "lamp.online"))["id"] == "desk"
        assert app.state.state_store.get("dev-a").online is False
        await conn.disconnect()


async def test_successful_config_put_emits_config_reloaded_without_secrets(
    driver: FakeDriver, store: ConfigStore
) -> None:
    async with running(make_app(driver, store)) as app:
        conn = await open_events(app)
        text = YAML + "# secret-looking comment\n"
        status, _ = await call(app, "PUT", "/api/config", {"text": text})
        assert status == 200
        data = await expect_next(conn, app, "config.reloaded")
        assert set(data) == {"at"}
        assert "secret" not in json.dumps(data) and "rooms" not in json.dumps(data)
        await assert_quiet(conn, app)
        await conn.disconnect()


async def test_invalid_config_put_emits_nothing(driver: FakeDriver, store: ConfigStore) -> None:
    async with running(make_app(driver, store)) as app:
        conn = await open_events(app)
        status, _ = await call(app, "PUT", "/api/config", {"text": "rooms: [oops"})
        assert status == 422
        status, _ = await call(app, "PUT", "/api/config", {"nope": 1})
        assert status == 422
        await assert_quiet(conn, app)
        await conn.disconnect()


async def test_too_large_config_put_emits_nothing(driver: FakeDriver, store: ConfigStore) -> None:
    async with running(make_app(driver, store)) as app:
        conn = await open_events(app)
        status, _ = await call(app, "PUT", "/api/config", {"text": "x" * (70 * 1024)})
        assert status == 413
        await assert_quiet(conn, app)
        await conn.disconnect()


async def test_events_reach_every_connected_client(driver: FakeDriver, store: ConfigStore) -> None:
    async with running(make_app(driver, store)) as app:
        one, two = await open_events(app), await open_events(app)
        await call(app, "POST", "/api/lamps/desk/command", {"power": True})
        assert (await expect_next(one, app, "lamp.updated"))["id"] == "desk"
        assert (await expect_next(two, app, "lamp.updated"))["id"] == "desk"
        await one.disconnect()
        await two.disconnect()


async def test_disconnect_removes_the_subscriber(driver: FakeDriver, store: ConfigStore) -> None:
    async with running(make_app(driver, store)) as app:
        bus = app.state.event_bus
        conn = await open_events(app)
        assert bus.subscriber_count == 1
        await conn.disconnect()
        assert bus.subscriber_count == 0
        await call(app, "POST", "/api/lamps/ceiling/command", {"power": True})  # still fine


async def test_slow_client_does_not_block_commands_or_other_clients(
    driver: FakeDriver, store: ConfigStore
) -> None:
    async with running(make_app(driver, store, sse_max_queue=4)) as app:
        slow, fast = await open_events(app), await open_events(app)
        slow.stall()
        for step in (1, 25, 50, 75, 100, 1, 25, 50):
            status, _ = await call(
                app, "POST", "/api/lamps/ceiling/command", {"power": True, "brightness": step}
            )
            assert status == 200  # commands never wait for the stuck client
            assert (await expect_next(fast, app, "lamp.updated"))["brightness"] == step
        # the stuck client got a resync hint, then its stream ended
        slow.resume()
        names = []
        while (chunk := await slow.next_chunk()) is not None:
            if chunk.startswith("event: "):
                names.append(chunk.split("\n")[0])
        assert names == ["event: lamp.updated", "event: resync"]  # 1 in flight, backlog dropped
        assert app.state.event_bus.subscriber_count == 1
        await fast.disconnect()
        await slow.disconnect()


async def test_shutdown_ends_open_streams(driver: FakeDriver, store: ConfigStore) -> None:
    app = make_app(driver, store)
    async with running(app):
        conn = await open_events(app)
    assert await conn.next_chunk() is None  # body completed by the lifespan, not by a disconnect
    await asyncio.wait_for(conn.task, TIMEOUT)
    assert app.state.event_bus.subscriber_count == 0


def replace_online(state: LampState) -> LampState:
    return replace(state, online=True)


async def test_first_state_seen_for_a_device_is_not_an_online_flip(
    driver: FakeDriver, store: ConfigStore
) -> None:
    # The bridge has seen nothing yet (no lifespan load), so even an offline first
    # state must produce lamp.updated only, never lamp.online.
    app = make_app(driver, store)
    bus = app.state.event_bus
    sub = bus.subscribe()
    state_store = app.state.state_store
    state_store._set("dev-a", LampState(False, 100, 50, None, "white", online=False))
    assert (await sub.get()).name == "lamp.updated"
    assert sub.pending == 0
