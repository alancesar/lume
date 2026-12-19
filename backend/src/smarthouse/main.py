from fastapi import FastAPI

from smarthouse.drivers import Driver


def create_app(driver: Driver) -> FastAPI:
    """Build the API wired to `driver` (kept in `app.state.driver`)."""
    app = FastAPI(title="Smarthouse")
    app.state.driver = driver

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    return app
