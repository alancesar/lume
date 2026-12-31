"""Errors of the device store. Messages name paths and device ids, never secrets."""


class DeviceStoreError(Exception):
    """Base error of the device store."""


class InvalidDeviceError(DeviceStoreError, ValueError):
    """A device field is empty."""


class DeviceNotFoundError(DeviceStoreError, LookupError):
    def __init__(self, device_id: str) -> None:
        super().__init__(f"unknown device: {device_id!r}")
        self.device_id = device_id


class DuplicateDeviceError(DeviceStoreError):
    def __init__(self, device_id: str) -> None:
        super().__init__(f"device already exists: {device_id!r}")
        self.device_id = device_id


class MasterKeyError(DeviceStoreError):
    """The master key cannot be used; stored secrets are unreadable."""


class MasterKeyPermissionError(MasterKeyError):
    """The master key file grants group or other permissions."""


class MasterKeyMissingError(MasterKeyError):
    """The master key file is missing while the database already holds encrypted data."""


class MasterKeyInvalidError(MasterKeyError):
    """The master key file is malformed or does not decrypt the stored keys."""
