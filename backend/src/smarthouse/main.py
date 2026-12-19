from collections.abc import Callable, Sequence

from fastapi import FastAPI

from smarthouse.api.config import install_config_errors
from smarthouse.api.config import router as config_router
from smarthouse.config import ConfigStore
from smarthouse.drivers import Driver


def create_app(
    driver: Driver,
    config_store: ConfigStore,
    known_devices: Callable[[], Sequence[str]],
) -> FastAPI:
    """Build the API.

    `driver` and `config_store` are kept in `app.state`. `known_devices` is a
    provider called on every request (the real ids come from SQLite in Stage 2.4).
    """
    app = FastAPI(title="Smarthouse")
    app.state.driver = driver
    app.state.config_store = config_store
    app.state.known_devices = known_devices

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    install_config_errors(app)
    app.include_router(config_router, prefix="/api")
    return app
