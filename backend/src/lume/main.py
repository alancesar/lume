import asyncio
import contextlib
import logging
from collections.abc import AsyncIterator, Callable, Sequence
from contextlib import AbstractAsyncContextManager, AsyncExitStack, asynccontextmanager
from pathlib import Path

from fastapi import APIRouter, FastAPI

from lume.api.config import install_config_errors
from lume.api.config import router as config_router
from lume.api.devices import router as devices_router
from lume.api.events import bridge_state_events
from lume.api.events import router as events_router
from lume.api.groups import router as groups_router
from lume.api.lamps import router as lamps_router
from lume.api.onboarding import router as onboarding_router
from lume.api.rooms import router as rooms_router
from lume.api.state import router as state_router
from lume.config import ConfigStore
from lume.devices import DeviceRepository
from lume.drivers import Driver
from lume.drivers.resilient import DEFAULT_TIMEOUT, ResilientDriver
from lume.events import DEFAULT_KEEPALIVE_SECONDS, DEFAULT_MAX_QUEUE, EventBus
from lume.onboarding import CLOUD_TIMEOUT_SECONDS, CloudClient, CloudImportRunner
from lume.spa import install_spa, warn_if_missing_build
from lume.state import StateStore
from lume.state.commands import CommandService
from lume.state.reconnect import DEFAULT_TICK, Reconnector, Sleep

logger = logging.getLogger(__name__)


def create_app(
    driver: Driver,
    config_store: ConfigStore,
    known_devices: Callable[[], Sequence[str]],
    *,
    sse_keepalive: float = DEFAULT_KEEPALIVE_SECONDS,
    sse_max_queue: int = DEFAULT_MAX_QUEUE,
    driver_timeout: float = DEFAULT_TIMEOUT,
    reconnect_sleep: Sleep = asyncio.sleep,
    reconnect_tick: float = DEFAULT_TICK,
    device_repository: DeviceRepository | None = None,
    cloud_client: CloudClient | None = None,
    cloud_timeout: float = CLOUD_TIMEOUT_SECONDS,
    lifecycle: AbstractAsyncContextManager[object] | None = None,
    request_scan: Callable[[], None] | None = None,
    frontend_dist: Path | None = None,
) -> FastAPI:
    """Build the API.

    `driver` and `config_store` are kept in `app.state`. `known_devices` is a
    provider called on every request (the CLI passes the `DeviceRepository`'s).
    `app.state.state_store` caches lamp state; it is loaded in the lifespan, so tests
    must use `with TestClient(app)`. Ids added or removed after startup need
    another `state_store.load()` or `load_new()`.

    `app.state.event_bus` feeds `GET /api/events`; the lifespan closes it on shutdown
    so open SSE streams end. `sse_keepalive` (seconds) and `sse_max_queue` (events per
    client) are injectable for tests.

    Resilience (ADR-03): the state store, commands and reconnect supervisor use
    `driver` wrapped in a `ResilientDriver` (`driver_timeout` seconds per call, 1
    retry); `app.state.driver` stays the raw driver. The lifespan also runs a
    `Reconnector` task (`app.state.reconnect_task`) that retries offline lamps with
    backoff 1 s to 30 s and is cancelled on shutdown. `reconnect_sleep` and
    `reconnect_tick` (seconds per tick) are injectable for tests.

    Onboarding (PRD 01, section 3): `device_repository` backs `GET
    /api/onboarding/status`, `POST /api/onboarding/import`, `POST /api/devices` and
    `DELETE /api/devices/{id}` (503 without it); `cloud_client` lists the Tuya Cloud
    devices for the import (503 without it; tests pass a fake). Both are kept in
    `app.state`; the client runs through `app.state.cloud_runner`, which waits
    `cloud_timeout` seconds at most and allows one live cloud call at a time (see
    `CloudImportRunner`). Callers usually pass
    `known_devices=device_repository.known_devices`; adds load the new ids into the
    state store so they appear at once. `request_scan` is called on the event loop after
    an add, or an import with new lamps or keys, to look for them on the LAN right away
    (the CLI passes the `TinyTuyaDriver`'s).

    Lifecycle: `lifecycle` is an optional async context manager the lifespan
    enters on startup and exits on shutdown (the CLI passes the `TinyTuyaDriver`,
    whose discovery loop it starts and stops). Order on startup: enter
    `lifecycle`, `state_store.load()`, start the reconnector. On shutdown, the
    reverse: cancel the reconnector, close the event bus, exit `lifecycle`. It is
    also exited when startup fails after entering it. It runs once per app, so a
    single-use context manager is fine. Lamps that `load()` cannot reach yet (for
    example before the first LAN scan finds them) start offline and the
    reconnector brings them back.

    SPA (PRD 01, section 2): with `frontend_dist`, the Vite build in that directory
    is served for paths outside `/api` (files, plus `index.html` for client-side
    routes; see `lume.spa`). Without it, or while the directory has no
    `index.html`, only the API is served and other paths answer the default 404.
    """
    resilient = ResilientDriver(driver, timeout=driver_timeout)
    state_store = StateStore(resilient, known_devices)
    commands = CommandService(resilient, state_store)
    reconnector = Reconnector(state_store, commands, sleep=reconnect_sleep, tick=reconnect_tick)
    event_bus = EventBus(sse_max_queue)
    bridge_state_events(event_bus, state_store, config_store)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        async with AsyncExitStack() as stack:
            if frontend_dist is not None:
                warn_if_missing_build(frontend_dist)
            if lifecycle is not None:
                await stack.enter_async_context(lifecycle)
            await state_store.load()
            snapshot = state_store.snapshot()
            if snapshot:
                online = sum(1 for state in snapshot.values() if state.online)
                logger.info("started with %d/%d lamps online", online, len(snapshot))
            else:
                logger.info("started with no lamps")
            task = asyncio.ensure_future(reconnector.run())
            app.state.reconnect_task = task
            try:
                yield
            finally:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task
                event_bus.close()
                logger.info("shutdown complete")

    app = FastAPI(title="Lume", lifespan=lifespan)
    app.state.state_store = state_store
    app.state.event_bus = event_bus
    app.state.sse_keepalive = sse_keepalive
    app.state.command_service = commands
    app.state.driver = driver
    app.state.config_store = config_store
    app.state.known_devices = known_devices
    app.state.device_repository = device_repository
    app.state.cloud_client = cloud_client
    app.state.request_scan = request_scan
    app.state.cloud_runner = (
        CloudImportRunner(cloud_client, timeout=cloud_timeout) if cloud_client is not None else None
    )

    api = APIRouter(prefix="/api")

    @api.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    install_config_errors(app)
    api.include_router(config_router)
    api.include_router(state_router)
    api.include_router(lamps_router)
    api.include_router(rooms_router)
    api.include_router(groups_router)
    api.include_router(events_router)
    api.include_router(onboarding_router)
    api.include_router(devices_router)
    app.include_router(api)
    if frontend_dist is not None:
        install_spa(app, frontend_dist)
    return app
