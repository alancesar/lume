import logging
import os
import sqlite3
from collections.abc import Iterator, Sequence
from pathlib import Path
from typing import Any

import pytest
from cryptography.fernet import Fernet
from fastapi import FastAPI
from fastapi.testclient import TestClient

from lume.__main__ import DEFAULT_FRONTEND_DIST, build_parser, frontend_dist, main
from lume.devices import DeviceRepository
from lume.drivers.tinytuya_driver import ClientConfig, Discovered, TinyTuyaDriver, TuyaClient
from lume.onboarding import CloudCredentials, CloudDevice
from lume.settings import Settings, get_settings


def test_fake_flag_is_accepted() -> None:
    args = build_parser(Settings()).parse_args(["--fake"])
    assert args.fake is True


def test_defaults_come_from_settings() -> None:
    args = build_parser(Settings(host="1.2.3.4", port=9999)).parse_args(["--fake"])
    assert (args.host, args.port) == ("1.2.3.4", 9999)


def test_host_and_port_can_be_overridden() -> None:
    args = build_parser(Settings()).parse_args(["--fake", "--host", "127.0.0.1", "--port", "1234"])
    assert (args.host, args.port) == ("127.0.0.1", 1234)


def test_log_level_comes_from_settings_and_can_be_overridden() -> None:
    assert build_parser(Settings(log_level="warning")).parse_args([]).log_level == "warning"
    args = build_parser(Settings()).parse_args(["--fake", "--log-level", "DEBUG"])
    assert args.log_level == "debug"


def test_uvicorn_gets_lume_log_config_and_level(
    monkeypatch: pytest.MonkeyPatch, isolated_settings: Path
) -> None:
    kwargs: dict[str, object] = {}

    def fake_run(app: object, **options: object) -> None:
        kwargs.update(options)

    monkeypatch.setattr("lume.__main__.uvicorn.run", fake_run)
    assert main(["--fake", "--log-level", "debug"]) == 0
    assert kwargs["log_level"] == "debug"
    log_config = kwargs["log_config"]
    assert isinstance(log_config, dict)
    assert log_config["loggers"]["lume"]["level"] == "DEBUG"
    assert log_config["loggers"]["tinytuya"]["level"] == "WARNING"


@pytest.fixture(autouse=True)
def _restore_loggers() -> Iterator[None]:
    """Keep `main()`'s `dictConfig` from affecting `caplog` in later test modules."""
    lume_logger = logging.getLogger("lume")
    tuya_logger = logging.getLogger("tinytuya")
    state = (
        lume_logger.level,
        list(lume_logger.handlers),
        lume_logger.propagate,
        tuya_logger.level,
    )
    yield
    lume_logger.setLevel(state[0])
    lume_logger.handlers[:] = state[1]
    lume_logger.propagate = state[2]
    tuya_logger.setLevel(state[3])


@pytest.fixture
def isolated_settings(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[Path]:
    monkeypatch.setenv("LUME_DATA_DIR", str(tmp_path))
    get_settings.cache_clear()
    yield tmp_path
    get_settings.cache_clear()


def test_fake_runs_uvicorn_with_demo_driver(
    monkeypatch: pytest.MonkeyPatch, isolated_settings: Path
) -> None:
    tmp_path = isolated_settings
    calls: list[tuple[object, str, int]] = []

    def fake_run(app: object, *, host: str, port: int, **_: object) -> None:
        calls.append((app, host, port))

    monkeypatch.setattr("lume.__main__.uvicorn.run", fake_run)
    assert main(["--fake", "--host", "127.0.0.1", "--port", "1234"]) == 0
    app, host, port = calls[0]
    assert (host, port) == ("127.0.0.1", 1234)
    assert "fake-teto" in app.state.driver.device_ids()  # type: ignore[attr-defined]
    assert "fake-teto" in app.state.known_devices()  # type: ignore[attr-defined]
    assert app.state.config_store.path == tmp_path / "config.fake.yaml"  # type: ignore[attr-defined]
    assert app.state.device_repository is None  # type: ignore[attr-defined]
    assert app.state.cloud_client is None  # type: ignore[attr-defined]


def test_uvicorn_gets_a_graceful_shutdown_timeout_so_sse_streams_cannot_hang_it(
    monkeypatch: pytest.MonkeyPatch, isolated_settings: Path
) -> None:
    kwargs: dict[str, object] = {}

    def fake_run(app: object, **options: object) -> None:
        kwargs.update(options)

    monkeypatch.setattr("lume.__main__.uvicorn.run", fake_run)
    assert main(["--fake"]) == 0
    timeout = kwargs["timeout_graceful_shutdown"]
    assert isinstance(timeout, int | float) and 0 < timeout <= 5


# --- the SPA build dir -----------------------------------------------------------------

REPO_ROOT = Path(__file__).resolve().parents[2]


def test_default_frontend_dist_is_the_repo_build_dir_whatever_the_cwd() -> None:
    assert DEFAULT_FRONTEND_DIST == REPO_ROOT / "frontend" / "dist"
    assert DEFAULT_FRONTEND_DIST.is_absolute()
    assert frontend_dist(Settings(_env_file=None)) == DEFAULT_FRONTEND_DIST  # type: ignore[call-arg]


def test_frontend_dist_setting_wins_over_the_default(tmp_path: Path) -> None:
    settings = Settings(_env_file=None, frontend_dist=tmp_path)  # type: ignore[call-arg]
    assert frontend_dist(settings) == tmp_path


def run_fake(monkeypatch: pytest.MonkeyPatch) -> FastAPI:
    apps: list[FastAPI] = []
    monkeypatch.setattr("lume.__main__.uvicorn.run", lambda app, **_: apps.append(app))
    assert main(["--fake"]) == 0
    return apps[0]


def test_fake_serves_the_configured_build(
    monkeypatch: pytest.MonkeyPatch, isolated_settings: Path
) -> None:
    dist = isolated_settings / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<!doctype html><title>built</title>")
    monkeypatch.setenv("LUME_FRONTEND_DIST", str(dist))
    with TestClient(run_fake(monkeypatch)) as client:
        response = client.get("/config")
        assert response.status_code == 200
        assert "built" in response.text
        assert client.get("/api/health").json() == {"status": "ok"}


def test_fake_starts_without_a_build(
    monkeypatch: pytest.MonkeyPatch, isolated_settings: Path
) -> None:
    monkeypatch.setenv("LUME_FRONTEND_DIST", str(isolated_settings / "missing"))
    with TestClient(run_fake(monkeypatch)) as client:
        assert client.get("/api/health").json() == {"status": "ok"}
        assert client.get("/config").json() == {"detail": "Not Found"}


# --- demo config of --fake ----------------------------------------------------------------


def test_fake_without_a_config_serves_the_demo_group_and_leaves_the_real_file_alone(
    monkeypatch: pytest.MonkeyPatch, isolated_settings: Path
) -> None:
    with TestClient(run_fake(monkeypatch)) as client:
        rooms = client.get("/api/state").json()["rooms"]
        (group,) = [group for room in rooms for group in room["groups"]]
        response = client.post(f"/api/groups/{group['id']}/command", json={"power": True})
        assert response.status_code == 200
        assert response.json()["skipped_offline"] == []
    # A config.yaml with demo lamps would pass for the real one in the next real run.
    assert not (isolated_settings / "config.yaml").exists()


def test_fake_keeps_edits_to_the_demo_config(
    monkeypatch: pytest.MonkeyPatch, isolated_settings: Path
) -> None:
    text = "rooms: []\n"
    with TestClient(run_fake(monkeypatch)) as client:
        assert client.put("/api/config", json={"text": text}).status_code == 200
    with TestClient(run_fake(monkeypatch)) as client:
        assert client.get("/api/config").json() == {"text": text}


def test_fake_uses_an_existing_config(
    monkeypatch: pytest.MonkeyPatch, isolated_settings: Path
) -> None:
    config = isolated_settings / "config.yaml"
    config.write_text("rooms: []\n")
    with TestClient(run_fake(monkeypatch)) as client:
        assert client.get("/api/state").json() == {"rooms": []}
    assert config.read_text() == "rooms: []\n"
    assert not (isolated_settings / "config.fake.yaml").exists()


# --- real wiring (no --fake): stubs only, never the LAN or the Tuya Cloud -----------------


def never_scan(device_ids: Sequence[str], scan_seconds: float) -> dict[str, Discovered]:
    raise AssertionError("tests never scan the LAN")


def no_client(config: ClientConfig) -> TuyaClient:
    raise AssertionError("tests never talk to a lamp")


class StubCloudClient:
    instances: list["StubCloudClient"] = []

    def __init__(self) -> None:
        StubCloudClient.instances.append(self)

    def fetch_devices(self, credentials: CloudCredentials) -> list[CloudDevice]:
        raise AssertionError("tests never call the Tuya Cloud")


class SpyRepository(DeviceRepository):
    verified: list["SpyRepository"] = []

    def verify(self) -> None:
        SpyRepository.verified.append(self)
        super().verify()


class Wiring:
    def __init__(self) -> None:
        self.drivers: list[tuple[TinyTuyaDriver, tuple[Any, ...], dict[str, Any]]] = []
        self.runs: list[tuple[FastAPI, dict[str, Any]]] = []

    def driver(self, *args: Any, **kwargs: Any) -> TinyTuyaDriver:
        driver = TinyTuyaDriver(*args, client_factory=no_client, scanner=never_scan)
        self.drivers.append((driver, args, kwargs))
        return driver

    def run(self, app: FastAPI, **options: Any) -> None:
        self.runs.append((app, options))


@pytest.fixture
def wiring(monkeypatch: pytest.MonkeyPatch, isolated_settings: Path) -> Wiring:
    stubs = Wiring()
    SpyRepository.verified.clear()
    StubCloudClient.instances.clear()
    monkeypatch.setattr("lume.__main__.DeviceRepository", SpyRepository)
    monkeypatch.setattr("lume.__main__.TinyTuyaDriver", stubs.driver)
    monkeypatch.setattr("lume.__main__.TinyTuyaCloudClient", StubCloudClient)
    monkeypatch.setattr("lume.__main__.uvicorn.run", stubs.run)
    return stubs


def test_real_mode_builds_repository_driver_and_cloud_client_from_settings(
    wiring: Wiring, isolated_settings: Path
) -> None:
    data_dir = isolated_settings
    assert main(["--host", "127.0.0.1", "--port", "1234"]) == 0
    [(app, options)] = wiring.runs
    assert (options["host"], options["port"]) == ("127.0.0.1", 1234)
    assert options["timeout_graceful_shutdown"] > 0

    repo = app.state.device_repository
    assert isinstance(repo, SpyRepository)
    assert (repo.db_path, repo.key_path) == (data_dir / "lume.db", data_dir / "master.key")
    assert SpyRepository.verified == [repo]

    [(driver, args, kwargs)] = wiring.drivers
    assert args == (repo,) and kwargs == {}
    assert app.state.driver is driver
    assert app.state.known_devices == repo.known_devices
    assert app.state.cloud_client is StubCloudClient.instances[0]
    assert app.state.request_scan == wiring.drivers[0][0].request_scan
    assert app.state.config_store.path == data_dir / "config.yaml"


@pytest.mark.parametrize("argv", [[], ["--fake"]])
def test_startup_prints_the_data_dir(
    wiring: Wiring,
    isolated_settings: Path,
    capsys: pytest.CaptureFixture[str],
    argv: list[str],
) -> None:
    assert main(argv) == 0
    assert capsys.readouterr().out == f"lume: data folder: {isolated_settings}\n"


def test_real_mode_ties_driver_discovery_to_the_app_lifespan(wiring: Wiring) -> None:
    assert main([]) == 0
    [(app, _)] = wiring.runs
    driver = app.state.driver
    with TestClient(app):
        assert driver.running
    assert not driver.running


def test_real_mode_starts_with_an_empty_database(wiring: Wiring, isolated_settings: Path) -> None:
    assert main([]) == 0
    [(app, _)] = wiring.runs
    with TestClient(app) as client:
        assert client.get("/api/state").status_code == 404
        assert client.get("/api/config").status_code == 404
        status = client.get("/api/onboarding/status")
        assert status.json() == {"device_count": 0, "has_config": False, "onboarded": False}
    assert not (isolated_settings / "master.key").exists()


LOCAL_KEY_SENTINEL = "local-key-sentinel-0123456789"


def stored_device(data_dir: Path) -> Path:
    repo = DeviceRepository(data_dir / "lume.db", data_dir / "master.key")
    repo.add("dev-1", "Teto", LOCAL_KEY_SENTINEL)
    return repo.key_path


def assert_clean_exit(
    wiring: Wiring, capsys: pytest.CaptureFixture[str], *, forbidden: Sequence[str], path: Path
) -> None:
    assert main([]) == 1
    captured = capsys.readouterr()
    assert wiring.runs == [] and wiring.drivers == []
    assert str(path) in captured.err
    assert "Traceback" not in captured.err
    for secret in [LOCAL_KEY_SENTINEL, *forbidden]:
        assert secret not in captured.err and secret not in captured.out


def test_real_mode_exits_1_when_the_master_key_does_not_decrypt(
    wiring: Wiring, isolated_settings: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    key_path = stored_device(isolated_settings)
    original = key_path.read_text().strip()
    replacement = Fernet.generate_key()
    key_path.write_bytes(replacement + b"\n")
    assert_clean_exit(wiring, capsys, forbidden=[original, replacement.decode()], path=key_path)


def test_real_mode_exits_1_when_the_master_key_is_missing(
    wiring: Wiring, isolated_settings: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    key_path = stored_device(isolated_settings)
    original = key_path.read_text().strip()
    key_path.unlink()
    assert_clean_exit(wiring, capsys, forbidden=[original], path=key_path)


def test_real_mode_exits_1_when_the_master_key_is_too_open(
    wiring: Wiring, isolated_settings: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    key_path = stored_device(isolated_settings)
    original = key_path.read_text().strip()
    os.chmod(key_path, 0o644)
    assert_clean_exit(wiring, capsys, forbidden=[original], path=key_path)


def assert_one_line_error(
    wiring: Wiring, capsys: pytest.CaptureFixture[str], *, path: Path
) -> None:
    assert main([]) == 1
    captured = capsys.readouterr()
    assert wiring.runs == [] and wiring.drivers == []
    assert captured.err.startswith("lume: cannot open the device store: ")
    assert captured.err.count("\n") == 1
    assert str(path) in captured.err


def test_real_mode_exits_1_when_the_database_is_corrupted(
    wiring: Wiring, isolated_settings: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    db_path = isolated_settings / "lume.db"
    db_path.write_bytes(b"this is not a sqlite database" * 100)
    assert_one_line_error(wiring, capsys, path=db_path)


def test_real_mode_exits_1_when_the_data_dir_cannot_be_used(
    wiring: Wiring,
    monkeypatch: pytest.MonkeyPatch,
    isolated_settings: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    # A real chmod would not stop root, so the refusal is simulated.
    db_path = isolated_settings / "lume.db"

    def refused(self: DeviceRepository) -> None:
        raise PermissionError(13, "Permission denied", str(db_path))

    monkeypatch.setattr(SpyRepository, "verify", refused)
    assert_one_line_error(wiring, capsys, path=db_path)


def test_real_mode_does_not_swallow_unrelated_startup_errors(
    wiring: Wiring, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken_verify(self: DeviceRepository) -> None:
        raise RuntimeError("not a device store error")

    monkeypatch.setattr(SpyRepository, "verify", broken_verify)
    with pytest.raises(RuntimeError, match="not a device store error"):
        main([])


def test_real_mode_serves_the_configured_build(
    wiring: Wiring, monkeypatch: pytest.MonkeyPatch, isolated_settings: Path
) -> None:
    dist = isolated_settings / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<!doctype html><title>built</title>")
    monkeypatch.setenv("LUME_FRONTEND_DIST", str(dist))
    assert main([]) == 0
    [(app, _)] = wiring.runs
    with TestClient(app) as client:
        assert "built" in client.get("/").text


def test_real_mode_emits_schema_migration_log_during_startup(
    wiring: Wiring, isolated_settings: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    db_path = isolated_settings / "lume.db"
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
    assert main([]) == 0
    captured = capsys.readouterr()
    assert "[lume.devices.repository]" in captured.err
    assert "schema v1 to v3" in captured.err
