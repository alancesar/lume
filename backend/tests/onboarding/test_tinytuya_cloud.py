"""The tinytuya Cloud adapter, with `tinytuya.Cloud` replaced: never the network."""

import json
import logging
import os
from typing import Any

import pytest
import requests
import tinytuya
from pydantic import SecretStr

from lume.onboarding import (
    CloudAuthError,
    CloudCredentials,
    CloudDevice,
    CloudUnavailableError,
)
from lume.onboarding.tinytuya_cloud import TinyTuyaCloudClient

ACCESS_ID = "sentinel-access-id-7f3a"
SECRET = "sentinel-cloud-secret-9c1d"
KEY_A = "sentinel-key-a-1111"


def creds(access_id: str = ACCESS_ID, secret: str = SECRET) -> CloudCredentials:
    return CloudCredentials(access_id=SecretStr(access_id), secret=SecretStr(secret), region="eu")


class StubCloud:
    """Stands in for `tinytuya.Cloud`; class attributes steer each test."""

    token: str | None = "token"
    error: Any = None
    devices: Any = []
    init_error: Exception | None = None
    devices_error: Exception | None = None
    instances: list["StubCloud"] = []

    def __init__(self, **kwargs: Any) -> None:
        self.kwargs = kwargs
        StubCloud.instances.append(self)
        # Like the real library: it logs the secret and keys at DEBUG.
        logging.getLogger("tinytuya.core.core").debug(
            "HEADERS secret=%s client_id=%s", kwargs.get("apiSecret"), kwargs.get("apiKey")
        )
        if StubCloud.init_error is not None:
            raise StubCloud.init_error
        self.token = StubCloud.token
        self.error = StubCloud.error

    def getdevices(self, **kwargs: Any) -> Any:
        logging.getLogger("tinytuya.core.core").debug("Cloud response: %r", StubCloud.devices)
        if StubCloud.devices_error is not None:
            raise StubCloud.devices_error
        return StubCloud.devices


@pytest.fixture(autouse=True)
def stub(monkeypatch: pytest.MonkeyPatch) -> type[StubCloud]:
    monkeypatch.setattr(StubCloud, "token", "token")
    monkeypatch.setattr(StubCloud, "error", None)
    monkeypatch.setattr(StubCloud, "init_error", None)
    monkeypatch.setattr(StubCloud, "devices_error", None)
    monkeypatch.setattr(StubCloud, "instances", [])
    monkeypatch.setattr(
        StubCloud,
        "devices",
        [
            {"id": "dev-a", "name": "Lamp A", "key": KEY_A, "category": "dj", "sub": False},
            {"id": "dev-s", "name": "Child", "key": "k-s", "category": "dj", "sub": True},
            {"id": "dev-n", "name": "No key", "key": "", "mac": "x"},
            {"name": "No id", "key": "k"},
            "garbage",
        ],
    )
    monkeypatch.setattr(tinytuya, "Cloud", StubCloud)
    return StubCloud


def test_maps_devices_and_passes_credentials_without_a_config_file() -> None:
    devices = TinyTuyaCloudClient().fetch_devices(creds())
    assert devices == [
        CloudDevice(id="dev-a", name="Lamp A", local_key=KEY_A, category="dj", sub=False),
        CloudDevice(id="dev-s", name="Child", local_key="k-s", category="dj", sub=True),
        CloudDevice(id="dev-n", name="No key", local_key="", category=None, sub=False),
        CloudDevice(id="", name="No id", local_key="k", category=None, sub=False),
        CloudDevice(id="", name="", local_key="", category=None, sub=False),
    ]
    [cloud] = StubCloud.instances
    assert cloud.kwargs["apiRegion"] == "eu"
    assert cloud.kwargs["apiKey"] == ACCESS_ID
    assert cloud.kwargs["apiSecret"] == SECRET
    assert cloud.kwargs["configFile"] == os.devnull


def test_device_repr_hides_the_key() -> None:
    [device, *_] = TinyTuyaCloudClient().fetch_devices(creds())
    assert KEY_A not in repr(device)


@pytest.mark.parametrize(("access_id", "secret"), [("", SECRET), (ACCESS_ID, " "), ("", "")])
def test_blank_credentials_never_reach_tinytuya(access_id: str, secret: str) -> None:
    with pytest.raises(CloudAuthError):
        TinyTuyaCloudClient().fetch_devices(creds(access_id, secret))
    assert StubCloud.instances == []


def test_token_failure_is_an_auth_error_not_an_empty_list() -> None:
    StubCloud.token = None
    StubCloud.error = {
        "Error": "Unable to Get Cloud Token",
        "Err": "911",
        "Payload": "Cloud _gettoken() failed: 'sign invalid'",
    }
    StubCloud.devices = []
    with pytest.raises(CloudAuthError):
        TinyTuyaCloudClient().fetch_devices(creds())


@pytest.mark.parametrize(
    "payload", ["Cloud _gettoken() failed: None", "Cloud _gettoken() failed: 'no response'", None]
)
def test_token_failure_without_a_tuya_message_is_unavailable(payload: str | None) -> None:
    StubCloud.token = None
    StubCloud.error = {"Error": "Unable to Get Cloud Token", "Err": "911", "Payload": payload}
    with pytest.raises(CloudUnavailableError):
        TinyTuyaCloudClient().fetch_devices(creds())


class FakeResponse:
    def __init__(self, status: int, text: str) -> None:
        self.status_code = status
        self.text = text
        self.content = text.encode()


@pytest.mark.parametrize(
    ("status", "text", "expected"),
    [
        (200, '{"success": false, "code": 1004, "msg": "sign invalid"}', CloudAuthError),
        (200, '{"success": false, "code": 1106, "msg": "permission deny"}', CloudAuthError),
        (502, "<html>Bad Gateway</html>", CloudUnavailableError),
        (500, "", CloudUnavailableError),
        (200, '{"unexpected": true}', CloudUnavailableError),
    ],
)
def test_real_tinytuya_token_answers_are_classified(
    monkeypatch: pytest.MonkeyPatch, status: int, text: str, expected: type[Exception]
) -> None:
    """The real `tinytuya.Cloud`, with `requests` answering offline."""
    monkeypatch.undo()  # drop the autouse stub: use the real class
    calls: list[str] = []

    def fake_get(url: str, **kwargs: Any) -> FakeResponse:
        calls.append(url)
        return FakeResponse(status, text)

    def no_network(*args: Any, **kwargs: Any) -> None:
        raise AssertionError("unexpected request")

    monkeypatch.setattr(requests, "get", fake_get)
    monkeypatch.setattr(requests, "request", no_network)
    monkeypatch.setattr(requests, "post", no_network)
    with pytest.raises(expected):
        TinyTuyaCloudClient().fetch_devices(creds())
    assert calls and all("token" in url for url in calls)


def answer(code: Any, msg: str) -> str:
    return json.dumps({"success": False, "code": code, "msg": msg, "t": 1})


@pytest.mark.parametrize(
    ("code", "msg", "expected"),
    [
        (1001, "secret invalid", CloudAuthError),
        (1005, "clientId invalid", CloudAuthError),
        (28841002, "Cloud development plan expired", CloudAuthError),
        (28841105, "Project is not authorized to use this API", CloudAuthError),
        (500, "system error, please contact the admin", CloudUnavailableError),
        (1110, "concurrent request over limit", CloudUnavailableError),
        (1111, "system is busy, please retry later", CloudUnavailableError),
        (1199, "your requests are too frequent", CloudUnavailableError),
        (28841004, "Trial Edition quota is exhausted", CloudUnavailableError),
        (28841104, "API quota is exhausted", CloudUnavailableError),
        # Unknown, missing or odd codes: see TRANSIENT_CODES for why it is this side.
        (987654, "brand new error", CloudAuthError),
        (None, "no code", CloudAuthError),
        (["500"], "odd code", CloudAuthError),
    ],
)
def test_tuya_codes_tell_temporary_errors_from_refusals(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    code: Any,
    msg: str,
    expected: type[Exception],
) -> None:
    """The real `tinytuya.Cloud`, which drops the code, with `requests` answering offline."""
    monkeypatch.undo()
    caplog.set_level(logging.DEBUG)
    monkeypatch.setattr(requests, "get", lambda *a, **k: FakeResponse(200, answer(code, msg)))
    with pytest.raises(expected) as info:
        TinyTuyaCloudClient().fetch_devices(creds())
    assert msg not in str(info.value)
    if isinstance(code, int):
        assert str(code) in caplog.text
    for secret in (ACCESS_ID, SECRET):
        assert secret not in caplog.text


TOKEN_INVALID = answer(1010, "token invalid")


class FakeTuya:
    """`requests.get` for the real `tinytuya.Cloud`: scripted answers, the last one repeats."""

    def __init__(self, tokens: list[str], lists: list[str]) -> None:
        self.answers = {"token": tokens, "list": lists}
        self.calls: list[tuple[str, str | None]] = []  # what was asked, with which token

    def get(self, url: str, headers: dict[str, str]) -> FakeResponse:
        kind = "token" if "/token?" in url else "list"
        self.calls.append((kind, headers.get("access_token")))
        answers = self.answers[kind]
        return FakeResponse(200, answers.pop(0) if len(answers) > 1 else answers[0])


def token(value: str) -> str:
    return json.dumps({"success": True, "result": {"access_token": value}})


DEVICES = json.dumps(
    {
        "success": True,
        "result": {
            "devices": [{"id": "dev-a", "name": "Lamp A", "local_key": KEY_A, "category": "dj"}],
            "has_more": False,
            "total": 1,
        },
    }
)


@pytest.mark.parametrize(
    ("tokens", "lists", "calls"),
    [
        ([TOKEN_INVALID], [DEVICES], [("token", None)]),
        (
            [token("t1"), TOKEN_INVALID],
            [TOKEN_INVALID],
            [("token", None), ("list", "t1"), ("token", None)],
        ),
        (
            [token("t1"), token("t2")],
            [TOKEN_INVALID],
            [("token", None), ("list", "t1"), ("token", None), ("list", "t2")],
        ),
    ],
    ids=["first token refused", "renewal refused", "renewed token refused"],
)
def test_a_refused_token_stops_after_a_few_requests(
    monkeypatch: pytest.MonkeyPatch,
    tokens: list[str],
    lists: list[str],
    calls: list[tuple[str, str | None]],
) -> None:
    """tinytuya alone asks for a token again until RecursionError (issue #93)."""
    monkeypatch.undo()
    tuya = FakeTuya(tokens, lists)
    monkeypatch.setattr(requests, "get", tuya.get)
    with pytest.raises(CloudUnavailableError):
        TinyTuyaCloudClient().fetch_devices(creds())
    assert tuya.calls == calls


def test_a_token_that_expires_while_listing_is_renewed_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.undo()
    tuya = FakeTuya([token("t1"), token("t2")], [TOKEN_INVALID, DEVICES])
    monkeypatch.setattr(requests, "get", tuya.get)
    [device] = TinyTuyaCloudClient().fetch_devices(creds())
    assert (device.id, device.local_key) == ("dev-a", KEY_A)
    assert tuya.calls[:4] == [("token", None), ("list", "t1"), ("token", None), ("list", "t2")]
    assert [kind for kind, _ in tuya.calls].count("token") == 2


@pytest.mark.parametrize(
    "error",
    [requests.ConnectionError("boom"), requests.Timeout("slow"), TypeError("odd"), KeyError("x")],
)
def test_errors_while_connecting_are_unavailable(error: Exception) -> None:
    StubCloud.init_error = error
    with pytest.raises(CloudUnavailableError) as info:
        TinyTuyaCloudClient().fetch_devices(creds())
    assert info.value.__cause__ is None
    assert info.value.__suppress_context__


@pytest.mark.parametrize(
    "error", [requests.ConnectionError("boom"), KeyError("result"), TypeError("odd")]
)
def test_errors_while_listing_are_unavailable(error: Exception) -> None:
    StubCloud.devices_error = error
    with pytest.raises(CloudUnavailableError):
        TinyTuyaCloudClient().fetch_devices(creds())


@pytest.mark.parametrize(
    "result", [{"Error": "Unable to get device list", "Err": "904", "Payload": None}, None, "x"]
)
def test_an_error_result_is_unavailable(result: Any) -> None:
    StubCloud.devices = result
    with pytest.raises(CloudUnavailableError):
        TinyTuyaCloudClient().fetch_devices(creds())


def test_error_messages_never_carry_secrets() -> None:
    StubCloud.init_error = requests.ConnectionError(f"failed with {SECRET}")
    with pytest.raises(CloudUnavailableError) as info:
        TinyTuyaCloudClient().fetch_devices(creds())
    assert SECRET not in str(info.value)
    assert SECRET not in repr(info.value)


def test_tinytuya_debug_logs_are_silenced(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    TinyTuyaCloudClient().fetch_devices(creds())
    assert logging.getLogger("tinytuya").getEffectiveLevel() == logging.WARNING
    for secret in (ACCESS_ID, SECRET, KEY_A):
        assert secret not in caplog.text


def test_cloud_connection_and_list_failures_are_logged_without_secrets(
    caplog: pytest.LogCaptureFixture,
) -> None:
    StubCloud.init_error = requests.ConnectionError(f"failed with {SECRET}")
    with caplog.at_level(logging.WARNING), pytest.raises(CloudUnavailableError):
        TinyTuyaCloudClient().fetch_devices(creds())
    assert any("ConnectionError" in r.getMessage() for r in caplog.records)
    assert SECRET not in caplog.text

    caplog.clear()
    StubCloud.init_error = None
    StubCloud.devices_error = KeyError(f"bad {SECRET}")
    with caplog.at_level(logging.WARNING), pytest.raises(CloudUnavailableError):
        TinyTuyaCloudClient().fetch_devices(creds())
    assert any("KeyError" in r.getMessage() for r in caplog.records)
    assert SECRET not in caplog.text

    caplog.clear()
    StubCloud.devices_error = None
    StubCloud.devices = {"Error": "bad", "Payload": SECRET}
    with caplog.at_level(logging.WARNING), pytest.raises(CloudUnavailableError):
        TinyTuyaCloudClient().fetch_devices(creds())
    assert any("unexpected payload" in r.getMessage() for r in caplog.records)
    assert SECRET not in caplog.text
