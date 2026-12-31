from pathlib import Path

import pytest

from lume.settings import Settings, get_settings

BACKEND_DIR = Path(__file__).resolve().parents[1]


def load_settings() -> Settings:
    # `_env_file=None` keeps tests from reading a real `.env`.
    return Settings(_env_file=None)  # type: ignore[call-arg]


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch: pytest.MonkeyPatch) -> None:
    import os

    for key in list(os.environ):
        if key.startswith("LUME_"):
            monkeypatch.delenv(key)


def test_defaults() -> None:
    settings = load_settings()
    assert settings.host == "0.0.0.0"
    assert settings.port == 8000
    assert settings.data_dir == BACKEND_DIR / "data"
    assert settings.mqtt_enabled is False
    assert settings.mqtt_host == "localhost"
    assert settings.mqtt_port == 1883
    assert settings.mqtt_username is None
    assert settings.mqtt_password is None
    assert settings.mqtt_topic_prefix == "lume"
    assert settings.frontend_dist is None
    assert settings.log_level == "info"


def test_env_overrides(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LUME_HOST", "127.0.0.1")
    monkeypatch.setenv("LUME_PORT", "9000")
    monkeypatch.setenv("LUME_DATA_DIR", "/tmp/sh")
    monkeypatch.setenv("LUME_MQTT_ENABLED", "true")
    monkeypatch.setenv("LUME_MQTT_HOST", "broker.lan")
    monkeypatch.setenv("LUME_MQTT_PORT", "8883")
    monkeypatch.setenv("LUME_MQTT_USERNAME", "user")
    monkeypatch.setenv("LUME_MQTT_PASSWORD", "hunter2")
    monkeypatch.setenv("LUME_MQTT_TOPIC_PREFIX", "home")
    settings = load_settings()
    assert settings.host == "127.0.0.1"
    assert settings.port == 9000
    assert settings.data_dir == Path("/tmp/sh")
    assert settings.mqtt_enabled is True
    assert settings.mqtt_host == "broker.lan"
    assert settings.mqtt_port == 8883
    assert settings.mqtt_username == "user"
    assert settings.mqtt_password is not None
    assert settings.mqtt_password.get_secret_value() == "hunter2"
    assert settings.mqtt_topic_prefix == "home"


def test_unknown_env_is_ignored(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LUME_UNKNOWN", "x")
    assert load_settings().port == 8000


def test_mqtt_password_not_in_repr(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LUME_MQTT_PASSWORD", "hunter2")
    settings = load_settings()
    assert "hunter2" not in repr(settings)
    assert "hunter2" not in str(settings)


def test_get_settings_is_cached() -> None:
    get_settings.cache_clear()
    assert get_settings() is get_settings()
    get_settings.cache_clear()


def test_frontend_dist_comes_from_the_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LUME_FRONTEND_DIST", "/srv/lume/dist")
    assert load_settings().frontend_dist == Path("/srv/lume/dist")


def test_an_empty_frontend_dist_means_the_default(monkeypatch: pytest.MonkeyPatch) -> None:
    # `Path("")` is `Path(".")`, which is truthy and would serve the cwd as the build.
    monkeypatch.setenv("LUME_FRONTEND_DIST", "")
    assert load_settings().frontend_dist is None


def test_the_default_data_dir_does_not_depend_on_the_cwd(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.chdir(tmp_path)
    assert load_settings().data_dir == BACKEND_DIR / "data"


def test_a_relative_data_dir_is_inside_the_backend_whatever_the_cwd(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("LUME_DATA_DIR", "fresh/data")
    assert load_settings().data_dir == BACKEND_DIR / "fresh" / "data"


def test_an_empty_data_dir_means_the_default(monkeypatch: pytest.MonkeyPatch) -> None:
    # `Path("")` is `Path(".")`, which would put the master key next to the code.
    monkeypatch.setenv("LUME_DATA_DIR", "")
    assert load_settings().data_dir == BACKEND_DIR / "data"


@pytest.mark.parametrize(
    ("raw", "expected"),
    [("debug", "debug"), ("DEBUG", "debug"), (" Warning ", "warning"), ("", "info")],
)
def test_log_level_comes_from_env_and_normalizes(
    monkeypatch: pytest.MonkeyPatch, raw: str, expected: str
) -> None:
    monkeypatch.setenv("LUME_LOG_LEVEL", raw)
    assert load_settings().log_level == expected


def test_invalid_log_level_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LUME_LOG_LEVEL", "verbose")
    with pytest.raises(ValueError):
        load_settings()
