"""`python -m lume`: build the app and serve it with uvicorn.

Real mode (the default) reads `Settings` and wires the `DeviceRepository`
(SQLite under `data_dir`), a `TinyTuyaDriver` over it (wrapped by `create_app`
in a `ResilientDriver`) and the `TinyTuyaCloudClient` for the onboarding import;
`known_devices` is the repository's. The driver is passed as the app's
`lifecycle`, so LAN discovery starts with the lifespan and stops on shutdown. A
lamp found by an earlier run is read at its saved address; the others start
offline until a scan finds them and the reconnector brings them back. An empty
database is fine: no master key is needed until the first device, and the API
answers as documented (404 for state and config until onboarding).

Before serving, `DeviceRepository.verify()` checks that the master key decrypts
the stored keys. A `DeviceStoreError` (missing, too open or wrong master key, or
an unsupported database), a corrupted database or an unusable `data_dir` prints
one line to stderr and exits 1 before any socket is opened; the message carries
paths only, never key material.

`--fake` serves the demo lamps of a `FakeDriver`, with no repository and no
cloud client (onboarding answers 503). Without a `config.yaml` it uses a demo
config, with a lamp group, kept in `config.fake.yaml`.

Both modes print the data folder in use to stdout before opening it.

Both modes also serve the built SPA (`lume.spa`) from
`LUME_FRONTEND_DIST` or, by default, `DEFAULT_FRONTEND_DIST`: the
repository's `frontend/dist`, located from this file, not from the cwd (right
for the `uv run` editable install; a non-editable install should set the
variable). Without a build there, only the API is served.
"""

import argparse
import sqlite3
import sys
from collections.abc import Sequence
from pathlib import Path

import uvicorn
from fastapi import FastAPI

from lume.config import ConfigStore
from lume.demo import demo_config_store, seed_demo_lamps
from lume.devices import DeviceRepository, DeviceStoreError
from lume.drivers.fake import FakeDriver
from lume.drivers.tinytuya_driver import TinyTuyaDriver
from lume.logging_config import LOG_LEVELS, configure_logging
from lume.main import create_app
from lume.onboarding.tinytuya_cloud import TinyTuyaCloudClient
from lume.settings import Settings, get_settings

# uvicorn waits for open connections before the app's shutdown, and an SSE stream never
# ends by itself. After this many seconds it cancels them so Ctrl+C returns and the
# lifespan (which closes the event bus and stops discovery) runs.
GRACEFUL_SHUTDOWN_SECONDS = 3

# backend/src/lume/__main__.py -> the repository root -> frontend/dist.
DEFAULT_FRONTEND_DIST = Path(__file__).resolve().parents[3] / "frontend" / "dist"


def frontend_dist(settings: Settings) -> Path:
    return settings.frontend_dist or DEFAULT_FRONTEND_DIST


def build_parser(settings: Settings) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="lume", description="Lume backend")
    parser.add_argument("--fake", action="store_true", help="use FakeDriver with demo lamps")
    parser.add_argument("--host", default=settings.host)
    parser.add_argument("--port", type=int, default=settings.port)
    parser.add_argument(
        "--log-level",
        default=settings.log_level,
        choices=LOG_LEVELS,
        type=str.lower,
        help="logging verbosity (default: %(default)s)",
    )
    return parser


def build_fake_app(settings: Settings) -> FastAPI:
    driver = FakeDriver()
    seed_demo_lamps(driver)
    store = demo_config_store(settings)
    return create_app(
        driver, store, known_devices=driver.device_ids, frontend_dist=frontend_dist(settings)
    )


def build_real_app(settings: Settings) -> FastAPI:
    """Raises `DeviceStoreError` when the device store cannot be used."""
    repository = DeviceRepository.from_settings(settings)
    try:
        repository.verify()
    except (sqlite3.Error, OSError) as exc:
        raise DeviceStoreError(f"cannot use {repository.db_path}: {exc}") from exc
    driver = TinyTuyaDriver(repository)
    return create_app(
        driver,
        ConfigStore.from_settings(settings),
        known_devices=repository.known_devices,
        device_repository=repository,
        cloud_client=TinyTuyaCloudClient(),
        lifecycle=driver,
        request_scan=driver.request_scan,
        frontend_dist=frontend_dist(settings),
    )


def main(argv: Sequence[str] | None = None) -> int:
    settings = get_settings()
    args = build_parser(settings).parse_args(argv)
    log_config = configure_logging(args.log_level)
    print(f"lume: data folder: {settings.data_dir}", flush=True)
    if args.fake:
        app = build_fake_app(settings)
    else:
        try:
            app = build_real_app(settings)
        except DeviceStoreError as exc:
            print(f"lume: cannot open the device store: {exc}", file=sys.stderr)
            return 1
    uvicorn.run(
        app,
        host=args.host,
        port=args.port,
        log_config=log_config,
        log_level=args.log_level,
        timeout_graceful_shutdown=GRACEFUL_SHUTDOWN_SECONDS,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
