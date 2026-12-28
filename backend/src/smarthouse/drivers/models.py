"""Normalized lamp types shared by every driver.

Values are normalized (steps, not Tuya scales); conversion to the device scale
belongs to each real driver.
"""

from dataclasses import dataclass
from typing import Literal

BRIGHTNESS_STEPS: tuple[int, ...] = (1, 25, 50, 75, 100)
COLOR_TEMP_STEPS: tuple[int, ...] = (0, 25, 50, 75, 100)

Mode = Literal["white", "color"]


class DriverError(Exception):
    """Base error for any driver failure."""


class DeviceOfflineError(DriverError):
    """The device is not reachable."""


class UnknownDeviceError(DriverError):
    """The device id is not known to the driver."""


class InvalidCommandError(ValueError):
    """The command carries values outside the allowed steps/ranges (API: 422)."""


class UnsupportedCommandError(InvalidCommandError):
    """A valid command that this lamp has no feature for (API: 422).

    `field` is the command field the lamp cannot take.
    """

    def __init__(self, message: str, field: str) -> None:
        super().__init__(message)
        self.field = field


def _is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


@dataclass(frozen=True)
class Color:
    """Hue 0..360, saturation 0..100.

    Raises InvalidCommandError at construction. That error is a ValueError and
    deliberately NOT a DriverError: the API layer must map it to 422 explicitly.
    This module is the single source of truth for step validation.
    """

    h: int
    s: int

    def __post_init__(self) -> None:
        if not _is_int(self.h) or not 0 <= self.h <= 360:
            raise InvalidCommandError(f"color.h must be an integer in 0..360, got {self.h!r}")
        if not _is_int(self.s) or not 0 <= self.s <= 100:
            raise InvalidCommandError(f"color.s must be an integer in 0..100, got {self.s!r}")


@dataclass(frozen=True)
class LampCommand:
    """A partial lamp update; at least one field must be set.

    Raises InvalidCommandError at construction. That error is a ValueError and
    deliberately NOT a DriverError: the API layer must map it to 422 explicitly.
    This module is the single source of truth for step validation.
    """

    power: bool | None = None
    brightness: int | None = None
    color_temp: int | None = None
    color: Color | None = None

    def __post_init__(self) -> None:
        if self.brightness is not None and (
            not _is_int(self.brightness) or self.brightness not in (0, *BRIGHTNESS_STEPS)
        ):
            raise InvalidCommandError(
                f"brightness must be one of 0, {BRIGHTNESS_STEPS}, got {self.brightness!r}"
            )
        if self.color_temp is not None and (
            not _is_int(self.color_temp) or self.color_temp not in COLOR_TEMP_STEPS
        ):
            raise InvalidCommandError(
                f"color_temp must be one of {COLOR_TEMP_STEPS}, got {self.color_temp!r}"
            )
        if self.power is True and self.brightness == 0:
            raise InvalidCommandError("brightness 0 means power off; conflicts with power=true")
        if self.color is not None and self.color_temp is not None:
            raise InvalidCommandError("color and color_temp are mutually exclusive")
        if (
            self.power is None
            and self.brightness is None
            and self.color_temp is None
            and self.color is None
        ):
            raise InvalidCommandError("command must set at least one field")


@dataclass(frozen=True)
class LampState:
    """Normalized lamp state.

    `supports_color` says whether the lamp can take a colour command and
    `supports_color_temp` whether its white has a temperature (without it,
    `color_temp` means nothing). Both default to False so a driver that does not
    set them never advertises an unconfirmed feature; every driver sets them
    explicitly. They are kept (via `replace`) while a lamp is off or offline.
    """

    power: bool
    brightness: int
    color_temp: int
    color: Color | None
    mode: Mode
    online: bool
    supports_color: bool = False
    supports_color_temp: bool = False

    @property
    def accepts_color_temp(self) -> bool:
        """False only for a lamp with neither temperature nor colour.

        A colour lamp without temperature takes `color_temp` too: it is the only
        command that brings it back to white, and the step itself is ignored.
        """
        return self.supports_color_temp or self.supports_color
