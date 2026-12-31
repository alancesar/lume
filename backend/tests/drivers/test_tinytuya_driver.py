"""TinyTuyaDriver with fake tinytuya clients and scanners: never the network."""

import asyncio
import logging
import threading
import time
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest

from lume.devices.errors import DeviceNotFoundError, MasterKeyInvalidError
from lume.devices.repository import Device, DeviceRepository
from lume.drivers import (
    Color,
    DeviceOfflineError,
    DriverError,
    LampCommand,
    LampState,
    UnknownDeviceError,
)
from lume.drivers.resilient import DEFAULT_TIMEOUT, ResilientDriver
from lume.drivers.tinytuya_driver import (
    DEFAULT_VERSION,
    DISCOVERY_INTERVAL,
    DISCOVERY_SCAN_SECONDS,
    MAX_BLOCKING_WAITS_PER_APPLY,
    TINYTUYA_SLEEP_ALLOWANCE,
    TINYTUYA_SOCKET_TIMEOUT,
    WAITS_CONNECT,
    WAITS_DEVICE22_REQUERY,
    WAITS_SESSION_KEY,
    WAITS_SET,
    WAITS_STATUS,
    WORST_CASE_APPLY_SECONDS,
    ClientConfig,
    Discovered,
    TinyTuyaDriver,
    scan_lan,
    tinytuya_client,
)

pytestmark = pytest.mark.anyio

KEY = "sentinel-lkey-5e9b"  # 18 chars, must never appear in logs or errors
WAIT = 2.0  # generous upper bound for thread hand-offs in tests

B_WHITE: dict[str, Any] = {"20": True, "21": "white", "22": 500, "23": 342, "24": "000003e803e8"}


def device(device_id: str, ip: str | None = "10.0.0.5", version: str | None = "3.4") -> Device:
    stamp = datetime(2026, 1, 1, tzinfo=UTC)
    return Device(device_id, f"Lamp {device_id}", ip, version, stamp, stamp)


class FakeRepo:
    def __init__(self, *devices: Device) -> None:
        self.devices = {d.id: d for d in devices}
        self.key_error: Exception | None = None
        self.network_error: Exception | None = None
        self.network_writes: list[tuple[str, str, str | None]] = []

    def get(self, device_id: str) -> Device:
        try:
            return self.devices[device_id]
        except KeyError:
            raise DeviceNotFoundError(device_id) from None

    def list(self) -> list[Device]:
        return list(self.devices.values())

    def update_network(self, device_id: str, *, ip: str, version: str | None) -> bool:
        self.network_writes.append((device_id, ip, version))
        if self.network_error is not None:
            raise self.network_error
        return True

    def local_key_for_driver(self, device_id: str) -> str:
        self.get(device_id)
        if self.key_error is not None:
            raise self.key_error
        return KEY


_UNSET: Any = object()


class FakeLamp:
    """One lamp behind the fake client. Thread-safe counters for pile-up tests."""

    def __init__(self, dps: Mapping[str, Any]) -> None:
        self.dps = dict(dps)
        self.sent: list[dict[str, Any]] = []
        self.status_result: Any = _UNSET
        self.set_result: Any = _UNSET
        self.raises: Exception | None = None
        self.block: threading.Event | None = None
        self.entered = threading.Event()
        self.started = 0
        self.running = 0
        self.max_running = 0
        self.closed = 0
        self._lock = threading.Lock()

    def _enter(self) -> None:
        with self._lock:
            self.started += 1
            self.running += 1
            self.max_running = max(self.max_running, self.running)
        self.entered.set()
        try:
            if self.block is not None:
                assert self.block.wait(WAIT * 5)
            if self.raises is not None:
                raise self.raises
        finally:
            with self._lock:
                self.running -= 1


class FakeClient:
    def __init__(self, lamp: FakeLamp) -> None:
        self.lamp = lamp

    def status(self) -> Any:
        self.lamp._enter()
        if self.lamp.status_result is not _UNSET:
            return self.lamp.status_result
        return {"devId": "x", "dps": dict(self.lamp.dps)}

    def set_multiple_values(self, data: dict[str, Any]) -> Any:
        self.lamp._enter()
        self.lamp.sent.append(dict(data))
        self.lamp.dps.update(data)
        if self.lamp.set_result is not _UNSET:
            return self.lamp.set_result
        return {"devId": "x", "dps": dict(data)}

    def close(self) -> None:
        self.lamp.closed += 1


class Factory:
    def __init__(self, lamps: dict[str, FakeLamp]) -> None:
        self.lamps = lamps
        self.configs: list[ClientConfig] = []

    def __call__(self, config: ClientConfig) -> FakeClient:
        self.configs.append(config)
        return FakeClient(self.lamps[config.device_id])


class FakeScanner:
    def __init__(self, found: Mapping[str, Discovered] | None = None) -> None:
        self.found = dict(found or {})
        self.calls: list[tuple[list[str], float]] = []
        self.block: threading.Event | None = None
        self.entered = threading.Event()
        self.raises: Exception | None = None

    def __call__(self, device_ids: Sequence[str], scan_seconds: float) -> Mapping[str, Discovered]:
        self.calls.append((list(device_ids), scan_seconds))
        self.entered.set()
        if self.block is not None:
            assert self.block.wait(WAIT * 5)
        if self.raises is not None:
            raise self.raises
        return dict(self.found)


def make(
    dps: Mapping[str, Any] = B_WHITE,
    *,
    repo: FakeRepo | None = None,
    scanner: FakeScanner | None = None,
    sleep: Any = None,
) -> tuple[TinyTuyaDriver, FakeLamp, Factory, FakeScanner]:
    lamp = FakeLamp(dps)
    factory = Factory({"a": lamp})
    scanner = scanner or FakeScanner()
    kwargs: dict[str, Any] = {}
    if sleep is not None:
        kwargs["sleep"] = sleep
    driver = TinyTuyaDriver(
        repo or FakeRepo(device("a")), client_factory=factory, scanner=scanner, **kwargs
    )
    return driver, lamp, factory, scanner


# --- reading and applying ---------------------------------------------------


async def test_get_state_reads_and_normalizes() -> None:
    driver, lamp, _, _ = make({**B_WHITE, "22": 333, "23": 990})
    assert await driver.get_state("a") == LampState(
        True, 25, 100, None, "white", True, supports_color=True, supports_color_temp=True
    )
    assert lamp.closed == 1


async def test_apply_full_white_sends_tuya_values() -> None:
    driver, lamp, _, _ = make({**B_WHITE, "20": False})
    state = await driver.apply("a", LampCommand(power=True, brightness=75, color_temp=25))
    assert lamp.sent == [{"20": True, "21": "white", "22": 750, "23": 79}]
    assert state == LampState(
        True, 75, 25, None, "white", True, supports_color=True, supports_color_temp=True
    )


async def test_apply_colour() -> None:
    driver, lamp, _, _ = make()
    state = await driver.apply("a", LampCommand(color=Color(300, 40)))
    assert lamp.sent == [{"20": True, "21": "colour", "24": "012c019001f4"}]
    assert state == LampState(
        True, 50, 50, Color(300, 40), "color", True, supports_color=True, supports_color_temp=True
    )


@pytest.mark.parametrize(
    ("dps", "expected"),
    [
        (B_WHITE, True),
        ({"1": True, "2": "white", "3": 128, "4": 87, "5": "ff00000000ffff"}, True),
        ({"1": True, "2": 255, "3": 0}, False),
    ],
    ids=["type-b", "type-a", "type-c"],
)
async def test_supports_color_comes_from_the_detected_profile(
    dps: dict[str, Any], expected: bool
) -> None:
    driver, _, _, _ = make(dps)
    assert (await driver.get_state("a")).supports_color is expected
    assert (await driver.apply("a", LampCommand(power=True))).supports_color is expected


async def test_colour_to_type_c_is_a_driver_error_and_sends_nothing() -> None:
    driver, lamp, _, _ = make({"1": True, "2": 255, "3": 0})
    with pytest.raises(DriverError, match="does not support colour"):
        await driver.apply("a", LampCommand(color=Color(120, 80)))
    assert lamp.sent == []


async def test_apply_power_off() -> None:
    driver, lamp, _, _ = make()
    state = await driver.apply("a", LampCommand(power=False))
    assert lamp.sent == [{"20": False}]
    assert state.power is False


async def test_ack_without_dps_uses_what_was_sent() -> None:
    driver, lamp, _, _ = make()
    lamp.set_result = None
    state = await driver.apply("a", LampCommand(brightness=100))
    assert state.brightness == 100


async def test_reported_values_win_over_sent_values() -> None:
    driver, lamp, _, _ = make()
    lamp.set_result = {"dps": {"22": 260}}  # lamp clamped the value itself
    state = await driver.apply("a", LampCommand(brightness=100))
    assert state.brightness == 25


async def test_colour_on_a_white_only_lamp_is_502_and_sends_nothing() -> None:
    driver, lamp, _, _ = make({"1": True, "2": 255, "3": 0})
    with pytest.raises(DriverError) as info:
        await driver.apply("a", LampCommand(color=Color(1, 1)))
    assert not isinstance(info.value, DeviceOfflineError)
    assert lamp.sent == []


async def test_connect_reads_the_lamp_and_disconnect_is_a_noop() -> None:
    driver, lamp, _, _ = make()
    await driver.connect("a")
    assert lamp.started == 1
    await driver.disconnect("a")
    assert lamp.started == 1


# --- error mapping -----------------------------------------------------------


@pytest.mark.parametrize("code", ["901", "902", "905"])
async def test_unreachable_codes_are_offline(code: str) -> None:
    driver, lamp, _, _ = make()
    lamp.status_result = {"Error": "x", "Err": code, "Payload": None}
    with pytest.raises(DeviceOfflineError):
        await driver.get_state("a")


async def test_set_timeout_is_offline() -> None:
    driver, lamp, _, _ = make()
    lamp.set_result = {"Error": "x", "Err": "902", "Payload": None}
    with pytest.raises(DeviceOfflineError):
        await driver.apply("a", LampCommand(brightness=25))


@pytest.mark.parametrize(
    "result",
    [
        None,
        {"Error": "bad", "Err": "904", "Payload": None},
        {"Error": "bad", "Err": "914", "Payload": None},
        {"dps": "nope"},
        {"no": "dps"},
        "garbage",
        {"dps": {"7": 1}},
        {"dps": {**B_WHITE, "22": "bright"}},
    ],
)
async def test_unexpected_payloads_are_generic_driver_errors(result: Any) -> None:
    driver, lamp, _, _ = make()
    lamp.status_result = result
    with pytest.raises(DriverError) as info:
        await driver.get_state("a")
    assert not isinstance(info.value, DeviceOfflineError | UnknownDeviceError)


async def test_socket_errors_are_offline() -> None:
    driver, lamp, _, _ = make()
    lamp.raises = ConnectionRefusedError("refused")
    with pytest.raises(DeviceOfflineError):
        await driver.get_state("a")


async def test_unexpected_exceptions_are_driver_errors() -> None:
    driver, lamp, _, _ = make()
    lamp.raises = ValueError(f"boom {KEY}")
    with pytest.raises(DriverError) as info:
        await driver.get_state("a")
    assert KEY not in str(info.value)
    assert info.value.__cause__ is None and info.value.__suppress_context__


async def test_unknown_device() -> None:
    driver, _, _, _ = make()
    with pytest.raises(UnknownDeviceError):
        await driver.get_state("nope")
    with pytest.raises(UnknownDeviceError):
        await driver.is_online("nope")


async def test_store_failure_is_a_driver_error() -> None:
    repo = FakeRepo(device("a"))
    repo.key_error = MasterKeyInvalidError("master key does not decrypt")
    driver, _, _, _ = make(repo=repo)
    with pytest.raises(DriverError):
        await driver.get_state("a")


@pytest.mark.parametrize("version", ["2.0", "abc", "3.9"])
async def test_unsupported_version_is_a_driver_error(version: str) -> None:
    driver, lamp, _, _ = make(repo=FakeRepo(device("a", version=version)))
    with pytest.raises(DriverError):
        await driver.get_state("a")
    assert lamp.started == 0


# --- addresses and discovery -------------------------------------------------


async def test_stored_ip_and_version_are_the_fallback() -> None:
    driver, _, factory, _ = make()
    await driver.get_state("a")
    config = factory.configs[0]
    assert (config.ip, config.version, config.local_key) == ("10.0.0.5", "3.4", KEY)


async def test_default_version_when_none_known() -> None:
    driver, _, factory, _ = make(repo=FakeRepo(device("a", version=None)))
    await driver.get_state("a")
    assert factory.configs[0].version == DEFAULT_VERSION == "3.3"


async def test_discovery_wins_over_the_repository() -> None:
    scanner = FakeScanner({"a": Discovered(ip="10.0.0.9", version="3.5")})
    driver, _, factory, _ = make(scanner=scanner)
    assert await driver.refresh_discovery() is True
    assert scanner.calls == [(["a"], DISCOVERY_SCAN_SECONDS)]
    await driver.get_state("a")
    assert (factory.configs[0].ip, factory.configs[0].version) == ("10.0.0.9", "3.5")


async def test_discovery_without_version_keeps_the_stored_version() -> None:
    scanner = FakeScanner({"a": Discovered(ip="10.0.0.9", version=None)})
    driver, _, factory, _ = make(scanner=scanner)
    await driver.refresh_discovery()
    await driver.get_state("a")
    assert (factory.configs[0].ip, factory.configs[0].version) == ("10.0.0.9", "3.4")


async def test_no_ip_at_all_is_offline_without_a_client() -> None:
    driver, _, factory, _ = make(repo=FakeRepo(device("a", ip=None)))
    with pytest.raises(DeviceOfflineError):
        await driver.get_state("a")
    assert factory.configs == []
    assert await driver.is_online("a") is False


async def test_a_lamp_found_later_comes_online() -> None:
    scanner = FakeScanner()
    driver, _, _, _ = make(repo=FakeRepo(device("a", ip=None)), scanner=scanner)
    await driver.refresh_discovery()
    assert await driver.is_online("a") is False
    scanner.found = {"a": Discovered(ip="10.0.0.7", version="3.3")}
    await driver.refresh_discovery()
    assert await driver.is_online("a") is True
    assert (await driver.get_state("a")).online is True


async def test_failed_scan_keeps_the_previous_addresses() -> None:
    scanner = FakeScanner({"a": Discovered(ip="10.0.0.9", version="3.5")})
    driver, _, factory, _ = make(scanner=scanner)
    await driver.refresh_discovery()
    scanner.raises = OSError("no broadcast")
    assert await driver.refresh_discovery() is False
    await driver.get_state("a")
    assert factory.configs[0].ip == "10.0.0.9"


async def test_is_online_follows_the_last_call() -> None:
    driver, lamp, _, _ = make()
    assert await driver.is_online("a") is True
    lamp.status_result = {"Error": "x", "Err": "905", "Payload": None}
    with pytest.raises(DeviceOfflineError):
        await driver.get_state("a")
    assert await driver.is_online("a") is False
    lamp.status_result = _UNSET
    await driver.get_state("a")
    assert await driver.is_online("a") is True


def test_timing_constants() -> None:
    assert DISCOVERY_INTERVAL == 60.0
    assert DISCOVERY_SCAN_SECONDS < DISCOVERY_INTERVAL
    assert TINYTUYA_SOCKET_TIMEOUT < DEFAULT_TIMEOUT
    # Wait counts derived from tinytuya's source (see the module docstring).
    assert (WAITS_CONNECT, WAITS_SESSION_KEY, WAITS_STATUS) == (1, 2, 1)
    assert (WAITS_DEVICE22_REQUERY, WAITS_SET) == (1, 1)
    waits = WAITS_CONNECT + WAITS_SESSION_KEY + WAITS_STATUS + WAITS_DEVICE22_REQUERY + WAITS_SET
    assert waits == MAX_BLOCKING_WAITS_PER_APPLY
    worst = waits * TINYTUYA_SOCKET_TIMEOUT + TINYTUYA_SLEEP_ALLOWANCE
    assert pytest.approx(worst) == WORST_CASE_APPLY_SECONDS
    assert round(worst, 6) <= DEFAULT_TIMEOUT - 0.5  # margin below the ResilientDriver timeout


async def test_discovery_runs_every_60_seconds_until_closed() -> None:
    delays: list[float] = []
    third = asyncio.Event()

    async def sleep(delay: float) -> None:
        delays.append(delay)
        if len(delays) == 3:
            third.set()
            await asyncio.Event().wait()

    scanner = FakeScanner()
    driver, _, _, _ = make(scanner=scanner, sleep=sleep)
    await driver.start()
    await driver.start()  # idempotent
    await asyncio.wait_for(third.wait(), WAIT)
    assert len(scanner.calls) == 3
    assert delays == [DISCOVERY_INTERVAL] * 3
    await driver.aclose()
    assert driver.running is False
    await driver.aclose()  # idempotent


async def test_context_manager_starts_and_closes() -> None:
    scanner = FakeScanner()
    driver, _, _, _ = make(scanner=scanner)
    async with driver:
        assert driver.running is True
        await asyncio.to_thread(scanner.entered.wait, WAIT)
    assert driver.running is False


async def test_a_scan_never_overlaps_the_previous_one() -> None:
    scanner = FakeScanner()
    scanner.block = threading.Event()
    driver, _, _, _ = make(scanner=scanner)
    try:
        first = asyncio.create_task(driver.refresh_discovery())
        assert await asyncio.to_thread(scanner.entered.wait, WAIT)
        assert await driver.refresh_discovery() is False
        first.cancel()  # the coroutine gives up, the thread keeps scanning
        with pytest.raises(asyncio.CancelledError):
            await first
        assert await driver.refresh_discovery() is False
        assert len(scanner.calls) == 1
    finally:
        scanner.block.set()
    await asyncio.sleep(0.05)
    assert await driver.refresh_discovery() is True
    assert len(scanner.calls) == 2


async def test_aclose_does_not_wait_for_a_hung_scan() -> None:
    scanner = FakeScanner()
    scanner.block = threading.Event()
    driver, _, _, _ = make(scanner=scanner)
    try:
        await driver.start()
        assert await asyncio.to_thread(scanner.entered.wait, WAIT)
        started = time.monotonic()
        await driver.aclose()
        assert time.monotonic() - started < 0.5
        assert driver.running is False
    finally:
        scanner.block.set()


# --- blocking calls ------------------------------------------------------------


async def test_hung_call_times_out_without_piling_up_threads() -> None:
    driver, lamp, _, _ = make()
    resilient = ResilientDriver(driver, timeout=0.05, retries=1)
    lamp.block = threading.Event()
    try:
        for _ in range(3):
            with pytest.raises(DeviceOfflineError):
                await resilient.apply("a", LampCommand(brightness=100))
        assert lamp.started == 1  # retries and later calls waited, none started a thread
        assert lamp.max_running == 1
    finally:
        lamp.block.set()
    lamp.block = None
    state = await asyncio.wait_for(driver.apply("a", LampCommand(brightness=25)), WAIT)
    # The timed-out apply never sent its command late; only the newer one went out.
    assert lamp.sent == [{"20": True, "21": "white", "22": 250}]
    assert state.brightness == 25
    assert lamp.max_running == 1


async def test_late_result_of_a_timed_out_read_is_dropped() -> None:
    driver, lamp, _, _ = make()
    resilient = ResilientDriver(driver, timeout=0.05, retries=0)
    lamp.block = threading.Event()
    with pytest.raises(DeviceOfflineError):
        await resilient.get_state("a")
    lamp.dps["22"] = 1000  # the lamp changed meanwhile
    lamp.block.set()
    lamp.block = None
    state = await asyncio.wait_for(driver.get_state("a"), WAIT)
    assert state.brightness == 100
    assert lamp.max_running == 1


async def test_devices_do_not_block_each_other() -> None:
    lamp_a, lamp_b = FakeLamp(B_WHITE), FakeLamp(B_WHITE)
    driver = TinyTuyaDriver(
        FakeRepo(device("a"), device("b")),
        client_factory=Factory({"a": lamp_a, "b": lamp_b}),
        scanner=FakeScanner(),
    )
    lamp_a.block = threading.Event()
    try:
        hung = asyncio.create_task(driver.get_state("a"))
        assert await asyncio.to_thread(lamp_a.entered.wait, WAIT)
        assert (await asyncio.wait_for(driver.get_state("b"), WAIT)).online
    finally:
        lamp_a.block.set()
    await hung


# --- secrets -------------------------------------------------------------------


async def test_local_key_never_in_logs_reprs_or_errors(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    driver, lamp, factory, _ = make()
    lamp.raises = OSError(f"socket died {KEY}")
    errors: list[BaseException] = []
    for result in (_UNSET, {"Error": "x", "Err": "904", "Payload": KEY}):
        lamp.status_result = result
        try:
            await driver.get_state("a")
        except DriverError as exc:
            errors.append(exc)
        lamp.raises = None
    assert len(errors) == 2
    texts = [caplog.text, repr(driver), *map(str, errors), *map(repr, errors)]
    texts += [repr(c) for c in factory.configs]
    assert all(KEY not in text for text in texts)


async def test_discovery_logs_saved_address_without_key(caplog: pytest.LogCaptureFixture) -> None:
    driver, _, _, _ = make(
        repo=FakeRepo(device("a", ip=None)),
        scanner=FakeScanner({"a": Discovered(ip="192.168.1.50", version="3.4")}),
    )
    with caplog.at_level(logging.DEBUG):
        assert await driver.refresh_discovery() is True
    assert any(
        r.name == "lume.drivers.tinytuya_driver"
        and r.levelno == logging.INFO
        and "a" in r.getMessage()
        and "192.168.1.50" in r.getMessage()
        for r in caplog.records
    )
    assert KEY not in caplog.text


def test_real_client_is_configured_and_hides_the_key() -> None:
    """Builds a real tinytuya.Device (no I/O happens with an IP and a version)."""
    key = "0123456789abcdef"
    client = tinytuya_client(ClientConfig("dev-x", "192.0.2.1", key, "3.4"))
    try:
        assert key not in repr(client)
        inner = client._device
        assert inner.address == "192.0.2.1"
        assert inner.version == 3.4
        assert inner.connection_timeout == TINYTUYA_SOCKET_TIMEOUT
        assert inner.socketRetryLimit == 1
        assert inner.sendRetryLimit == 0
        assert inner.retry is False
        assert inner.sendWait == 0.01  # part of TINYTUYA_SLEEP_ALLOWANCE
        assert inner.max_simultaneous_dps == 0  # no per-DP re-sends (1 s sleeps)
        assert inner.socket is None
    finally:
        client.close()


def test_scan_lan_uses_the_tinytuya_scanner(monkeypatch: pytest.MonkeyPatch) -> None:
    import tinytuya.scanner

    seen: dict[str, Any] = {}

    def devices(**kwargs: Any) -> dict[str, Any]:
        seen.update(kwargs)
        return {
            "a": {"ip": "10.0.0.9", "version": "3.5", "gwId": "a"},
            "b": {"ip": "", "version": "3.3"},
            "other": {"ip": "10.0.0.99", "version": "3.3"},
        }

    monkeypatch.setattr(tinytuya.scanner, "devices", devices)
    found = scan_lan(["a", "b"], 4.0)
    assert found == {"a": Discovered(ip="10.0.0.9", version="3.5")}
    assert seen["scantime"] == 4.0
    assert seen["verbose"] is False and seen["poll"] is False and seen["byID"] is True
    assert seen["wantids"] == ["a", "b"]
    assert seen["tuyadevices"] == [{"id": "a"}, {"id": "b"}]  # never reads devices.json


async def test_local_key_is_not_a_local_in_failing_frames() -> None:
    """Tools that capture traceback locals must not see the key."""

    def failing_factory(config: ClientConfig) -> FakeClient:
        raise ConnectionResetError("client could not be built")

    driver = TinyTuyaDriver(
        FakeRepo(device("a")), client_factory=failing_factory, scanner=FakeScanner()
    )
    with pytest.raises(DeviceOfflineError) as info:
        await driver.get_state("a")
    original = info.value.__context__
    assert isinstance(original, ConnectionResetError)
    tb = original.__traceback__
    names: list[str] = []
    seen: list[str] = []
    while tb is not None:
        names.append(tb.tb_frame.f_code.co_name)
        seen += [repr(v) for v in tb.tb_frame.f_locals.values()]
        tb = tb.tb_next
    assert "_client" in names  # the frame that fetched the key is captured
    assert all(KEY not in text for text in seen)


# --- saving what discovery found (issue #51) ----------------------------------


async def test_discovered_address_survives_a_restart(tmp_path: Path) -> None:
    repo = DeviceRepository(tmp_path / "lume.db", tmp_path / "master.key")
    repo.add("a", "Lamp a", KEY)
    scanner = FakeScanner({"a": Discovered(ip="10.0.0.9", version="3.5")})
    first = TinyTuyaDriver(repo, client_factory=Factory({"a": FakeLamp(B_WHITE)}), scanner=scanner)
    await first.refresh_discovery()
    # A new process: nothing in memory and no scan yet.
    again = DeviceRepository(repo.db_path, repo.key_path)
    factory = Factory({"a": FakeLamp(B_WHITE)})
    fresh = TinyTuyaDriver(again, client_factory=factory, scanner=FakeScanner())
    assert (await fresh.get_state("a")).online is True
    [config] = factory.configs
    assert (config.ip, config.version) == ("10.0.0.9", "3.5")


@pytest.mark.parametrize(
    ("found", "writes"),
    [
        (Discovered("10.0.0.5", "3.4"), []),
        (Discovered("10.0.0.5", None), []),
        (Discovered("10.0.0.9", "3.4"), [("a", "10.0.0.9", "3.4")]),
        (Discovered("10.0.0.5", "3.5"), [("a", "10.0.0.5", "3.5")]),
        # A version this driver cannot speak never replaces a stored one.
        (Discovered("10.0.0.5", "9.9"), []),
        (Discovered("10.0.0.9", "9.9"), [("a", "10.0.0.9", None)]),
        # tinytuya answers 3.1 also when the lamp did not say its version.
        (Discovered("10.0.0.5", "3.1"), []),
        (Discovered("10.0.0.9", "3.1"), [("a", "10.0.0.9", None)]),
    ],
)
async def test_only_a_changed_address_is_saved(
    found: Discovered, writes: list[tuple[str, str, str | None]]
) -> None:
    repo = FakeRepo(device("a", ip="10.0.0.5", version="3.4"))
    driver, _, _, _ = make(repo=repo, scanner=FakeScanner({"a": found}))
    await driver.refresh_discovery()
    assert repo.network_writes == writes


@pytest.mark.parametrize(
    "error", [DeviceNotFoundError("a"), MasterKeyInvalidError("x"), OSError("disk full")]
)
async def test_a_failed_save_does_not_lose_the_scan(error: Exception) -> None:
    repo = FakeRepo(device("a"), device("b"))
    repo.network_error = error
    scanner = FakeScanner({"a": Discovered("10.0.0.9", None), "b": Discovered("10.0.0.8", None)})
    driver, _, factory, _ = make(repo=repo, scanner=scanner)
    assert await driver.refresh_discovery() is True
    assert [w[0] for w in repo.network_writes] == ["a", "b"]
    await driver.get_state("a")
    assert factory.configs[0].ip == "10.0.0.9"


# --- scanning on request ------------------------------------------------------


async def scans(scanner: FakeScanner, count: int) -> None:
    async with asyncio.timeout(WAIT):
        while len(scanner.calls) < count:
            await asyncio.sleep(0.005)


async def test_request_scan_cuts_the_pause_short() -> None:
    driver, _, _, scanner = make()  # a real 60 s pause
    async with driver:
        await scans(scanner, 1)
        await asyncio.sleep(0.05)  # now pausing
        driver.request_scan()
        driver.request_scan()  # joined with the one above
        await scans(scanner, 2)
        await asyncio.sleep(0.05)
        assert len(scanner.calls) == 2


async def test_request_during_a_scan_runs_another_one_after_it() -> None:
    """The running scan took its list of ids before the new lamp was stored."""
    repo = FakeRepo(device("a"))
    scanner = FakeScanner()
    scanner.block = threading.Event()
    driver, _, _, _ = make(repo=repo, scanner=scanner)
    async with driver:
        try:
            assert await asyncio.to_thread(scanner.entered.wait, WAIT)
            repo.devices["b"] = device("b")
            driver.request_scan()
        finally:
            scanner.block.set()
        await scans(scanner, 2)
    assert [ids for ids, _ in scanner.calls] == [["a"], ["a", "b"]]


async def test_no_task_is_left_behind_by_a_request_or_the_shutdown() -> None:
    before = asyncio.all_tasks()
    driver, _, _, scanner = make()
    async with driver:
        await scans(scanner, 1)
        await asyncio.sleep(0.02)
        driver.request_scan()
        await scans(scanner, 2)
        await asyncio.sleep(0.02)
        # The loop, its pause and its wake-up; the first pause is gone.
        assert len(asyncio.all_tasks() - before) == 3
    await asyncio.sleep(0)
    assert asyncio.all_tasks() == before


def test_discovery_can_restart_on_another_event_loop() -> None:
    driver, _, _, scanner = make()

    async def run(count: int) -> None:
        async with driver:
            await scans(scanner, count - 1)
            await asyncio.sleep(0.02)
            driver.request_scan()
            await scans(scanner, count)
            await asyncio.sleep(0.02)
            assert len(scanner.calls) == count  # pausing, not scanning in a loop

    asyncio.run(run(2))
    asyncio.run(run(4))


async def test_request_scan_is_ignored_while_stopped() -> None:
    driver, _, _, scanner = make()
    driver.request_scan()
    async with driver:
        await scans(scanner, 1)
    driver.request_scan()
    await asyncio.sleep(0.02)
    assert len(scanner.calls) == 1


async def test_a_version_of_3_1_is_saved_when_none_is_stored() -> None:
    repo = FakeRepo(device("a", ip=None, version=None))
    driver, _, _, _ = make(repo=repo, scanner=FakeScanner({"a": Discovered("10.0.0.9", "3.1")}))
    await driver.refresh_discovery()
    assert repo.network_writes == [("a", "10.0.0.9", "3.1")]
