"""Driver tests never touch the LAN: any outbound socket use fails the test.

asyncio's own self-pipe uses `socketpair` and `send`, which stay allowed;
`connect`, `connect_ex`, `bind`, `sendto`, `sendall` and `sendmsg` (what
tinytuya and its scanner need to reach a lamp or broadcast) raise instead.
"""

import socket
from typing import Any

import pytest


def _blocked(*args: Any, **kwargs: Any) -> None:
    raise AssertionError("driver tests must not open network connections")


@pytest.fixture(autouse=True)
def no_network(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("connect", "connect_ex", "bind", "sendto", "sendall", "sendmsg"):
        monkeypatch.setattr(socket.socket, name, _blocked)
