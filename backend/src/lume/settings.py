from functools import lru_cache
from pathlib import Path

from pydantic import SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from lume.logging_config import LogLevel

# backend/src/lume/settings.py -> backend/. Right for the `uv run` editable
# install; a non-editable install should set an absolute LUME_DATA_DIR.
BACKEND_DIR = Path(__file__).resolve().parents[2]
DEFAULT_DATA_DIR = BACKEND_DIR / "data"


class Settings(BaseSettings):
    """Runtime settings read from LUME_* environment variables or `.env`."""

    model_config = SettingsConfigDict(
        env_prefix="LUME_",
        env_file=".env",
        extra="ignore",
    )

    host: str = "0.0.0.0"
    port: int = 8000
    # Always absolute: a relative value is taken from `backend/`, not from the cwd,
    # which would start an empty database wherever the app happened to be run.
    data_dir: Path = DEFAULT_DATA_DIR
    # The Vite build served with the API; `None` means the CLI default (see __main__).
    frontend_dist: Path | None = None
    log_level: LogLevel = "info"

    mqtt_enabled: bool = False
    mqtt_host: str = "localhost"
    mqtt_port: int = 1883
    mqtt_username: str | None = None
    mqtt_password: SecretStr | None = None
    mqtt_topic_prefix: str = "lume"

    @field_validator("data_dir", mode="before")
    @classmethod
    def _empty_data_dir_is_the_default(cls, value: object) -> object:
        # An empty env var would become `Path(".")`, i.e. `backend/` itself.
        return DEFAULT_DATA_DIR if value == "" else value

    @field_validator("data_dir")
    @classmethod
    def _data_dir_is_absolute(cls, value: Path) -> Path:
        return BACKEND_DIR / value

    @field_validator("frontend_dist", mode="before")
    @classmethod
    def _empty_frontend_dist_is_unset(cls, value: object) -> object:
        # An empty env var would become `Path(".")` and serve the cwd as the build.
        return None if value == "" else value

    @field_validator("log_level", mode="before")
    @classmethod
    def _normalize_log_level(cls, value: object) -> object:
        if isinstance(value, str):
            normalized = value.strip().lower()
            return "info" if normalized == "" else normalized
        return value


@lru_cache
def get_settings() -> Settings:
    return Settings()
