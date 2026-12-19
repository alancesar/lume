from collections.abc import Iterator
from pathlib import Path

import pytest

from smarthouse.__main__ import build_parser, main
from smarthouse.settings import Settings, get_settings


def test_fake_flag_is_accepted() -> None:
    args = build_parser(Settings()).parse_args(["--fake"])
    assert args.fake is True


def test_defaults_come_from_settings() -> None:
    args = build_parser(Settings(host="1.2.3.4", port=9999)).parse_args(["--fake"])
    assert (args.host, args.port) == ("1.2.3.4", 9999)


def test_host_and_port_can_be_overridden() -> None:
    args = build_parser(Settings()).parse_args(["--fake", "--host", "127.0.0.1", "--port", "1234"])
    assert (args.host, args.port) == ("127.0.0.1", 1234)


def test_missing_fake_exits_2_with_message(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as exc:
        main([])
    assert exc.value.code == 2
    assert "Stage 2.4" in capsys.readouterr().err


@pytest.fixture
def isolated_settings(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[Path]:
    monkeypatch.setenv("SMARTHOUSE_DATA_DIR", str(tmp_path))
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

    monkeypatch.setattr("smarthouse.__main__.uvicorn.run", fake_run)
    assert main(["--fake", "--host", "127.0.0.1", "--port", "1234"]) == 0
    app, host, port = calls[0]
    assert (host, port) == ("127.0.0.1", 1234)
    assert "fake-teto" in app.state.driver.device_ids()  # type: ignore[attr-defined]
    assert "fake-teto" in app.state.known_devices()  # type: ignore[attr-defined]
    assert app.state.config_store.path == tmp_path / "config.yaml"  # type: ignore[attr-defined]


def test_uvicorn_gets_a_graceful_shutdown_timeout_so_sse_streams_cannot_hang_it(
    monkeypatch: pytest.MonkeyPatch, isolated_settings: Path
) -> None:
    kwargs: dict[str, object] = {}

    def fake_run(app: object, **options: object) -> None:
        kwargs.update(options)

    monkeypatch.setattr("smarthouse.__main__.uvicorn.run", fake_run)
    assert main(["--fake"]) == 0
    timeout = kwargs["timeout_graceful_shutdown"]
    assert isinstance(timeout, int | float) and 0 < timeout <= 5
