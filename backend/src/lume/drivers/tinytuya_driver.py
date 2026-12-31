"""`Driver` over tinytuya: LAN control of Tuya bulbs (ADR-01, PRD 01 sections 2 and 5).

Seams. tinytuya stays behind two small callables so tests inject fakes and never
touch the network: a `ClientFactory` builds a `TuyaClient` (``status``,
``set_multiple_values``, ``close``) from a `ClientConfig`, and a `Scanner` maps
device ids to `Discovered` addresses. The real ones are `tinytuya_client` and
`scan_lan`. Scales and DP layouts live in `tuya_dps`.

Blocking calls. tinytuya is blocking, and ``asyncio.timeout`` around a thread
does not stop the thread. So:

- Each call runs in its own daemon thread, behind a per-device lock that is
  released when the *thread* ends, not when the awaiting coroutine gives up. A
  device therefore never has more than one tinytuya call in flight; later calls
  (and `ResilientDriver` retries) wait on the lock, a wait that the timeout can
  cancel cleanly. Threads cannot pile up: at most one per device plus one scan.
- A timed-out call sets a cancel flag. `apply` checks it between reading the
  lamp and sending, so a call that timed out while reading never sends its
  command late. Once sent it cannot be undone; `apply` is idempotent anyway.
- The result of a timed-out call goes to an abandoned future and the driver
  keeps no lamp state of its own, so a late result never overwrites newer state.
- tinytuya's own retries are off (one connect attempt, no re-send, no extra
  receive) so `ResilientDriver` owns retrying, and every blocking wait is capped
  by ``TINYTUYA_SOCKET_TIMEOUT``. Threads therefore end on their own.

Timing budget of `apply` (one TCP connection per call, closed at its end;
nothing persists between calls). Every blocking socket wait is capped by
``TINYTUYA_SOCKET_TIMEOUT`` (0.4 s). Counted from tinytuya 1.22's source, the
worst case is ``MAX_BLOCKING_WAITS_PER_APPLY`` = 6 waits:

- connect: 1 (``connection_retry_limit=1``: no second attempt, no retry delay);
- session key, protocol 3.4/3.5 only: 2 (``_send_receive_quick(step1, 2)``
  reads up to two frames; step 3 is sent without a reply);
- status: 1 (``set_retry(False)`` gives no extra read for a null payload and
  ``send_retry_limit=0`` no re-send, so the 0.1 s retry sleeps never run);
- device22 re-query: 1 (``status()`` re-sends once on ``ERR_DEVTYPE``; in
  practice only 3.2/3.3 lamps, which skip the session key, but both are counted);
- set: 1 (``send_retry_limit=0`` also disables the one-DP-at-a-time fallback).

Plus ``TINYTUYA_SLEEP_ALLOWANCE`` (0.1 s) for the fixed ``sendWait`` sleeps:
6 x 0.4 + 0.1 = 2.5 s, half a second below the 3 s `ResilientDriver` timeout.
A read needs one wait less. On a LAN each wait normally takes milliseconds.
Caveat: the cap applies to each ``recv``; a lamp trickling a frame a few bytes
at a time could stretch one read. The per-device lock still keeps that to one
thread per lamp. The read before the set is kept on purpose instead of caching
the bulb type: partial commands (a brightness change in colour mode re-sends the
colour) and the reported state need the lamp's current DPs, since a set reply
usually carries only the changed ones, and the budget fits.

Discovery. `start()` runs a background loop (stop it with `aclose()`, or use the
driver as an async context manager): a UDP scan for the known device ids, at
most ``DISCOVERY_SCAN_SECONDS`` long, then a pause of ``DISCOVERY_INTERVAL`` (60
s), which `request_scan()` cuts short (used when a lamp is added); asked for
during a scan, it runs another one right after, since the running one does not
look for a lamp stored after it started. A scan never overlaps the previous one,
even after its coroutine was cancelled; `aclose()` cancels the loop without
waiting for a scan thread. Addresses: the last discovered IP and version win;
otherwise the IP and version stored in the repository; the version defaults to
``DEFAULT_VERSION``. A lamp with no IP at all is offline (`DeviceOfflineError`).
An address that differs from the stored one is saved in the repository, over
what was there (a value typed by the owner too), so a restart does not wait for
the first scan. The scan thread does it, away from the event loop and the
commands; a failed save is logged and the scan still counts. A version outside
``SUPPORTED_VERSIONS`` is never saved, and 3.1 never replaces a stored version:
tinytuya also answers it when a broadcast has none. tinytuya's scanner prints only with
``verbose=True``, so no stdout redirection is needed.

Errors. Unreachable (tinytuya errors 901 connect, 902 timeout, 905 offline,
socket errors, no IP) is `DeviceOfflineError`; an id missing from the repository
is `UnknownDeviceError`; any other tinytuya error code, an empty or malformed
answer, an unknown DP layout and any other exception is a generic `DriverError`
(502). Error messages carry the device id, an error code or an exception type,
never tinytuya's text.

Secrets. ``local_key`` comes from ``local_key_for_driver`` inside the worker
thread and goes only to the client. tinytuya's own ``repr`` prints the key, so
no tinytuya object is ever logged or put in an error; `ClientConfig` hides the
key from its repr; the ``tinytuya`` logger is kept at WARNING.
"""

import asyncio
import builtins
import concurrent.futures
import contextlib
import logging
import threading
from collections.abc import Awaitable, Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from types import TracebackType
from typing import Any, Protocol

import tinytuya

from lume.devices.errors import DeviceNotFoundError, DeviceStoreError
from lume.devices.repository import Device
from lume.drivers.models import (
    DeviceOfflineError,
    DriverError,
    LampCommand,
    LampState,
    UnknownDeviceError,
)
from lume.drivers.tuya_dps import (
    TuyaPayloadError,
    detect_profile,
    dps_for_command,
    state_from_dps,
)
from lume.tuya_logging import silence_tinytuya

silence_tinytuya()

logger = logging.getLogger(__name__)

DISCOVERY_INTERVAL = 60.0
DISCOVERY_SCAN_SECONDS = 8.0
TINYTUYA_SOCKET_TIMEOUT = 0.4
# Blocking socket waits of one apply, from tinytuya 1.22's source (module docstring).
WAITS_CONNECT = 1  # one connect attempt (connection_retry_limit=1)
WAITS_SESSION_KEY = 2  # 3.4/3.5: _send_receive_quick(step1, recv_retries=2)
WAITS_STATUS = 1  # status reply; set_retry(False) and send_retry_limit=0: no re-read
WAITS_DEVICE22_REQUERY = 1  # status() re-sends once on ERR_DEVTYPE
WAITS_SET = 1  # set reply; send_retry_limit=0 also disables the per-DP fallback
MAX_BLOCKING_WAITS_PER_APPLY = (
    WAITS_CONNECT + WAITS_SESSION_KEY + WAITS_STATUS + WAITS_DEVICE22_REQUERY + WAITS_SET
)
# Fixed sleeps: sendWait (0.01 s) after each of up to 3 sends, plus at most one
# sendWait per frame read on an empty recv (up to 5 frames).
TINYTUYA_SLEEP_ALLOWANCE = 0.1
WORST_CASE_APPLY_SECONDS = (
    MAX_BLOCKING_WAITS_PER_APPLY * TINYTUYA_SOCKET_TIMEOUT + TINYTUYA_SLEEP_ALLOWANCE
)
DEFAULT_VERSION = "3.3"
# What tinytuya's scanner answers when a broadcast carries no version.
SCANNER_DEFAULT_VERSION = "3.1"
SUPPORTED_VERSIONS = frozenset({"3.1", "3.2", "3.3", "3.4", "3.5"})
OFFLINE_ERROR_CODES = frozenset({"901", "902", "905"})


class DeviceSource(Protocol):
    """What the driver needs from `DeviceRepository`."""

    def get(self, device_id: str) -> Device: ...

    def list(self) -> builtins.list[Device]: ...

    def local_key_for_driver(self, device_id: str) -> str: ...

    def update_network(self, device_id: str, *, ip: str, version: str | None) -> bool: ...


@dataclass(frozen=True)
class ClientConfig:
    device_id: str
    ip: str
    local_key: str = field(repr=False)
    version: str


class TuyaClient(Protocol):
    def status(self) -> Any: ...

    def set_multiple_values(self, data: dict[str, Any]) -> Any: ...

    def close(self) -> None: ...


ClientFactory = Callable[[ClientConfig], TuyaClient]


@dataclass(frozen=True)
class Discovered:
    ip: str
    version: str | None


Scanner = Callable[[Sequence[str], float], Mapping[str, Discovered]]
Sleep = Callable[[float], Awaitable[None]]


class _TinyTuyaClient:
    """A `tinytuya.Device` for one call; never repr'd (its repr shows the key)."""

    def __init__(self, config: ClientConfig) -> None:
        self._id = config.device_id
        self._ip = config.ip
        # An IP and a version are always given: without them tinytuya scans the
        # network from the constructor.
        self._device = tinytuya.Device(
            config.device_id,
            address=config.ip,
            local_key=config.local_key,
            version=float(config.version),
            connection_timeout=TINYTUYA_SOCKET_TIMEOUT,
            connection_retry_limit=1,
            connection_retry_delay=0,
            send_retry_limit=0,
            persist=True,  # one connection for status + set; closed by close()
        )
        self._device.set_retry(False)

    def __repr__(self) -> str:
        return f"_TinyTuyaClient(device_id={self._id!r}, ip={self._ip!r})"

    def status(self) -> Any:
        return self._device.status()

    def set_multiple_values(self, data: dict[str, Any]) -> Any:
        return self._device.set_multiple_values(data)

    def close(self) -> None:
        self._device.close()


def tinytuya_client(config: ClientConfig) -> _TinyTuyaClient:
    return _TinyTuyaClient(config)


def scan_lan(device_ids: Sequence[str], scan_seconds: float) -> dict[str, Discovered]:
    """Blocking UDP discovery of `device_ids` with tinytuya's scanner."""
    from tinytuya import scanner

    wanted = list(device_ids)
    found = scanner.devices(
        verbose=False,
        scantime=scan_seconds,
        color=False,
        poll=False,
        byID=True,
        wantids=wanted,
        tuyadevices=[{"id": device_id} for device_id in wanted],  # skip devices.json
        assume_yes=True,
    )
    result: dict[str, Discovered] = {}
    for device_id in wanted:
        item = found.get(device_id) if isinstance(found, dict) else None
        if not isinstance(item, dict):
            continue
        ip, version = item.get("ip"), item.get("version")
        if isinstance(ip, str) and ip:
            result[device_id] = Discovered(ip=ip, version=str(version) if version else None)
    return result


def _in_thread[T](fn: Callable[[], T], name: str) -> "concurrent.futures.Future[T]":
    """Run `fn` in a daemon thread (a hung lamp never blocks process exit)."""
    future: concurrent.futures.Future[T] = concurrent.futures.Future()
    future.set_running_or_notify_cancel()  # a running future cannot be cancelled

    def target() -> None:
        try:
            result = fn()
        except BaseException as exc:
            future.set_exception(exc)
        else:
            future.set_result(result)

    threading.Thread(target=target, name=name, daemon=True).start()
    return future


@contextlib.contextmanager
def _translate(device_id: str) -> Iterator[None]:
    """Map every failure to a driver error without tinytuya's text."""
    try:
        yield
    except DriverError:
        raise
    except DeviceNotFoundError:
        raise UnknownDeviceError(device_id) from None
    except DeviceStoreError as exc:
        raise DriverError(f"{device_id}: device store failed ({type(exc).__name__})") from None
    except OSError as exc:
        raise DeviceOfflineError(f"{device_id}: network error ({type(exc).__name__})") from None
    except Exception as exc:
        name = type(exc).__name__
        raise DriverError(f"{device_id}: unexpected tinytuya failure ({name})") from None


def _raise_on_error(device_id: str, result: Any) -> None:
    if not isinstance(result, dict) or ("Err" not in result and "Error" not in result):
        return
    code = str(result.get("Err"))
    code = code if code.isdigit() else "unknown"
    if code in OFFLINE_ERROR_CODES:
        raise DeviceOfflineError(f"{device_id}: lamp unreachable (tinytuya error {code})")
    raise DriverError(f"{device_id}: lamp rejected the request (tinytuya error {code})")


def _status_dps(device_id: str, result: Any) -> dict[str, Any]:
    if result is None:
        raise TuyaPayloadError(f"{device_id}: empty status answer")
    _raise_on_error(device_id, result)
    dps = result.get("dps") if isinstance(result, dict) else None
    if not isinstance(dps, dict):
        raise TuyaPayloadError(f"{device_id}: status answer without data points")
    return dps


def _set_dps(device_id: str, result: Any) -> dict[str, Any]:
    """DPs the lamp confirmed; a bare ACK (None) confirms nothing extra."""
    _raise_on_error(device_id, result)
    dps = result.get("dps") if isinstance(result, dict) else None
    return dps if isinstance(dps, dict) else {}


class TinyTuyaDriver:
    def __init__(
        self,
        devices: DeviceSource,
        *,
        client_factory: ClientFactory = tinytuya_client,
        scanner: Scanner = scan_lan,
        sleep: Sleep = asyncio.sleep,
        interval: float = DISCOVERY_INTERVAL,
        scan_seconds: float = DISCOVERY_SCAN_SECONDS,
    ) -> None:
        silence_tinytuya()
        self._devices = devices
        self._factory = client_factory
        self._scanner = scanner
        self._sleep = sleep
        self._interval = interval
        self._scan_seconds = scan_seconds
        self._locks: dict[str, asyncio.Lock] = {}
        self._discovered: dict[str, Discovered] = {}
        self._offline: set[str] = set()
        self._scan: concurrent.futures.Future[dict[str, Discovered]] | None = None
        self._task: asyncio.Task[None] | None = None
        self._wake = asyncio.Event()

    def __repr__(self) -> str:
        return f"TinyTuyaDriver(discovered={len(self._discovered)}, running={self.running})"

    # --- lifecycle -----------------------------------------------------------

    @property
    def running(self) -> bool:
        return self._task is not None and not self._task.done()

    async def start(self) -> None:
        """Start background discovery (idempotent)."""
        if not self.running:
            self._wake = asyncio.Event()  # an event belongs to one event loop
            self._task = asyncio.create_task(self._discovery_loop(), name="tinytuya-discovery")

    async def aclose(self) -> None:
        """Stop discovery. Does not wait for a scan thread (it ends on its own)."""
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task

    async def __aenter__(self) -> "TinyTuyaDriver":
        await self.start()
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        await self.aclose()

    def request_scan(self) -> None:
        """Scan now instead of after the pause. Ignored while discovery is stopped.

        Call it on the event loop. Requests made before the next scan count as one.
        """
        self._wake.set()

    async def _discovery_loop(self) -> None:
        while True:
            self._wake.clear()
            await self.refresh_discovery()
            await self._pause()

    async def _pause(self) -> None:
        """Wait for the interval or for `request_scan`, whichever comes first."""
        pause = asyncio.ensure_future(self._sleep(self._interval))
        wake = asyncio.ensure_future(self._wake.wait())
        try:
            await asyncio.wait({pause, wake}, return_when=asyncio.FIRST_COMPLETED)
        finally:
            pause.cancel()
            wake.cancel()

    async def refresh_discovery(self) -> bool:
        """One scan; False when one is still running or it failed."""
        if self._scan is not None and not self._scan.done():
            return False
        scan = _in_thread(self._scan_blocking, "tinytuya-discovery")
        self._scan = scan
        try:
            found = await asyncio.wrap_future(scan)
        except Exception as exc:
            logger.debug("LAN discovery failed: %s", type(exc).__name__)
            return False
        self._discovered = {**self._discovered, **found}
        logger.debug("LAN discovery finished (%d found)", len(found))
        return True

    def _scan_blocking(self) -> dict[str, Discovered]:
        stored = {device.id: device for device in self._devices.list()}
        if not stored:
            return {}
        result = self._scanner(list(stored), self._scan_seconds)
        found = {k: v for k, v in result.items() if k in stored and isinstance(v, Discovered)}
        for device_id, address in found.items():
            self._save(stored[device_id], address)
        return found

    def _save(self, stored: Device, found: Discovered) -> None:
        version = found.version if found.version in SUPPORTED_VERSIONS else None
        if version == SCANNER_DEFAULT_VERSION and stored.version:
            version = None  # maybe not what the lamp said: keep the stored one
        if found.ip == stored.ip and version in (None, stored.version):
            return
        try:
            changed = self._devices.update_network(stored.id, ip=found.ip, version=version)
        except DeviceNotFoundError:
            pass  # removed during the scan
        except Exception as exc:
            logger.warning("could not save the address of %s (%s)", stored.id, type(exc).__name__)
        else:
            if changed:
                logger.info(
                    "discovered %s at %s (protocol %s)",
                    stored.id,
                    found.ip,
                    version or stored.version or DEFAULT_VERSION,
                )

    # --- Driver --------------------------------------------------------------

    async def connect(self, device_id: str) -> None:
        await self._call(device_id, lambda cancel: self._read(device_id))

    async def disconnect(self, device_id: str) -> None:
        """Nothing to do: no connection outlives a call."""

    async def get_state(self, device_id: str) -> LampState:
        return await self._call(device_id, lambda cancel: self._read(device_id))

    async def apply(self, device_id: str, command: LampCommand) -> LampState:
        return await self._call(device_id, lambda cancel: self._apply(device_id, command, cancel))

    async def is_online(self, device_id: str) -> bool:
        """No network: an address is known and the last call did not find it offline."""

        def has_address() -> bool:
            with _translate(device_id):
                return self._address(self._devices.get(device_id)) is not None

        known = await asyncio.to_thread(has_address)
        return known and device_id not in self._offline

    # --- worker side -----------------------------------------------------------

    async def _call[T](self, device_id: str, job: Callable[[threading.Event], T]) -> T:
        loop = asyncio.get_running_loop()
        lock = self._locks.setdefault(device_id, asyncio.Lock())
        await lock.acquire()
        cancel = threading.Event()

        def guarded() -> T:
            with _translate(device_id):
                return job(cancel)

        try:
            work = _in_thread(guarded, f"tinytuya-{device_id}")
        except BaseException:
            lock.release()
            raise

        def done(future: "concurrent.futures.Future[T]") -> None:
            with contextlib.suppress(RuntimeError):  # loop already closed
                loop.call_soon_threadsafe(self._finished, device_id, lock, future)

        work.add_done_callback(done)
        try:
            return await asyncio.wrap_future(work)
        except asyncio.CancelledError:
            cancel.set()
            raise

    def _finished(
        self, device_id: str, lock: asyncio.Lock, future: "concurrent.futures.Future[Any]"
    ) -> None:
        lock.release()
        exc = future.exception()
        if exc is None:
            self._offline.discard(device_id)
        elif isinstance(exc, DeviceOfflineError):
            self._offline.add(device_id)

    def _address(self, device: Device) -> tuple[str, str] | None:
        found = self._discovered.get(device.id)
        ip = found.ip if found else device.ip
        if not ip:
            return None
        version = (found.version if found else None) or device.version or DEFAULT_VERSION
        return ip, version

    @contextlib.contextmanager
    def _client(self, device_id: str) -> Iterator[TuyaClient]:
        device = self._devices.get(device_id)
        address = self._address(device)
        if address is None:
            raise DeviceOfflineError(f"{device_id}: no IP (not discovered, none stored)")
        ip, version = address
        if version not in SUPPORTED_VERSIONS:
            raise DriverError(f"{device_id}: unsupported protocol version {version!r}")
        # The key is never bound to a local, so frames captured by a traceback
        # (or tools that record locals) do not hold it.
        client = self._factory(
            ClientConfig(device_id, ip, self._devices.local_key_for_driver(device_id), version)
        )
        try:
            yield client
        finally:
            with contextlib.suppress(Exception):
                client.close()

    def _read(self, device_id: str) -> LampState:
        with self._client(device_id) as client:
            dps = _status_dps(device_id, client.status())
            return state_from_dps(dps, detect_profile(dps))

    def _apply(self, device_id: str, command: LampCommand, cancel: threading.Event) -> LampState:
        with self._client(device_id) as client:
            dps = _status_dps(device_id, client.status())
            profile = detect_profile(dps)
            out = dps_for_command(state_from_dps(dps, profile), profile, command)
            if cancel.is_set():  # timed out while reading: never send late
                logger.debug("%s: cancelled before sending command", device_id)
                raise DeviceOfflineError(f"{device_id}: timed out before sending")
            reply = _set_dps(device_id, client.set_multiple_values(out))
            return state_from_dps({**dps, **out, **reply}, profile)
