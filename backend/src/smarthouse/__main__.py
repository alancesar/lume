import argparse
import sys
from collections.abc import Sequence

import uvicorn

from smarthouse.config import ConfigStore
from smarthouse.demo import seed_demo_lamps
from smarthouse.drivers.fake import FakeDriver
from smarthouse.main import create_app
from smarthouse.settings import Settings, get_settings

# uvicorn waits for open connections before the app's shutdown, and an SSE stream never
# ends by itself. After this many seconds it cancels them so Ctrl+C returns and the
# lifespan (which closes the event bus) runs.
GRACEFUL_SHUTDOWN_SECONDS = 3


def build_parser(settings: Settings) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="smarthouse", description="Smarthouse backend")
    parser.add_argument("--fake", action="store_true", help="use FakeDriver with demo lamps")
    parser.add_argument("--host", default=settings.host)
    parser.add_argument("--port", type=int, default=settings.port)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser(get_settings())
    args = parser.parse_args(argv)
    if not args.fake:
        parser.error("the real TinyTuyaDriver arrives in Stage 2.4; run with --fake for now")
    driver = FakeDriver()
    seed_demo_lamps(driver)
    store = ConfigStore.from_settings(get_settings())
    app = create_app(driver, store, known_devices=driver.device_ids)
    uvicorn.run(
        app,
        host=args.host,
        port=args.port,
        timeout_graceful_shutdown=GRACEFUL_SHUTDOWN_SECONDS,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
