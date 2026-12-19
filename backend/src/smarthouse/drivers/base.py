from typing import Protocol

from smarthouse.drivers.models import LampCommand, LampState


class Driver(Protocol):
    """Lamp transport. Raises DriverError (DeviceOfflineError, UnknownDeviceError)."""

    async def connect(self, device_id: str) -> None: ...

    async def disconnect(self, device_id: str) -> None: ...

    async def get_state(self, device_id: str) -> LampState: ...

    async def apply(self, device_id: str, command: LampCommand) -> LampState: ...

    async def is_online(self, device_id: str) -> bool: ...
