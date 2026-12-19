from collections.abc import AsyncIterator, Callable, Sequence
from contextlib import asynccontextmanager

from fastapi import FastAPI

from smarthouse.api.config import install_config_errors
from smarthouse.api.config import router as config_router
from smarthouse.api.events import bridge_state_events
from smarthouse.api.events import router as events_router
from smarthouse.api.lamps import router as lamps_router
from smarthouse.api.rooms import router as rooms_router
from smarthouse.api.state import router as state_router
from smarthouse.config import ConfigStore
from smarthouse.drivers import Driver
from smarthouse.events import DEFAULT_KEEPALIVE_SECONDS, DEFAULT_MAX_QUEUE, EventBus
from smarthouse.state import StateStore
from smarthouse.state.commands import CommandService


def create_app(
    driver: Driver,
    config_store: ConfigStore,
    known_devices: Callable[[], Sequence[str]],
    *,
    sse_keepalive: float = DEFAULT_KEEPALIVE_SECONDS,
    sse_max_queue: int = DEFAULT_MAX_QUEUE,
) -> FastAPI:
    """Build the API.

    `driver` and `config_store` are kept in `app.state`. `known_devices` is a
    provider called on every request (the real ids come from SQLite in Stage 2.4).
    `app.state.state_store` caches lamp state; it is loaded in the lifespan, so tests
    must use `with TestClient(app)`. Ids added or removed after startup need
    another `state_store.load()`.

    `app.state.event_bus` feeds `GET /api/events`; the lifespan closes it on shutdown
    so open SSE streams end. `sse_keepalive` (seconds) and `sse_max_queue` (events per
    client) are injectable for tests.
    """
    state_store = StateStore(driver, known_devices)
    event_bus = EventBus(sse_max_queue)
    bridge_state_events(event_bus, state_store, config_store)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        await state_store.load()
        try:
            yield
        finally:
            event_bus.close()

    app = FastAPI(title="Smarthouse", lifespan=lifespan)
    app.state.state_store = state_store
    app.state.event_bus = event_bus
    app.state.sse_keepalive = sse_keepalive
    app.state.command_service = CommandService(driver, state_store)
    app.state.driver = driver
    app.state.config_store = config_store
    app.state.known_devices = known_devices

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    install_config_errors(app)
    app.include_router(config_router, prefix="/api")
    app.include_router(state_router, prefix="/api")
    app.include_router(lamps_router, prefix="/api")
    app.include_router(rooms_router, prefix="/api")
    app.include_router(events_router, prefix="/api")
    return app
