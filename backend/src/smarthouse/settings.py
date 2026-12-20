from functools import lru_cache
from pathlib import Path

from pydantic import SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime settings read from SMARTHOUSE_* environment variables or `.env`."""

    model_config = SettingsConfigDict(
        env_prefix="SMARTHOUSE_",
        env_file=".env",
        extra="ignore",
    )

    host: str = "0.0.0.0"
    port: int = 8000
    data_dir: Path = Path("data")
    # The Vite build served with the API; `None` means the CLI default (see __main__).
    frontend_dist: Path | None = None

    mqtt_enabled: bool = False
    mqtt_host: str = "localhost"
    mqtt_port: int = 1883
    mqtt_username: str | None = None
    mqtt_password: SecretStr | None = None
    mqtt_topic_prefix: str = "smarthouse"

    @field_validator("frontend_dist", mode="before")
    @classmethod
    def _empty_frontend_dist_is_unset(cls, value: object) -> object:
        # An empty env var would become `Path(".")` and serve the cwd as the build.
        return None if value == "" else value


@lru_cache
def get_settings() -> Settings:
    return Settings()
