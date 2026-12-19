import pytest

from smarthouse.drivers.models import (
    BRIGHTNESS_STEPS,
    COLOR_TEMP_STEPS,
    Color,
    InvalidCommandError,
    LampCommand,
)


def test_steps_constants() -> None:
    assert BRIGHTNESS_STEPS == (1, 25, 50, 75, 100)
    assert COLOR_TEMP_STEPS == (0, 25, 50, 75, 100)


@pytest.mark.parametrize("value", [1, 25, 50, 75, 100, 0])
def test_valid_brightness(value: int) -> None:
    assert LampCommand(brightness=value).brightness == value


@pytest.mark.parametrize("value", [10, 101, -1, 2, 99])
def test_invalid_brightness(value: int) -> None:
    with pytest.raises(InvalidCommandError):
        LampCommand(brightness=value)


@pytest.mark.parametrize("value", [0, 25, 50, 75, 100])
def test_valid_color_temp(value: int) -> None:
    assert LampCommand(color_temp=value).color_temp == value


@pytest.mark.parametrize("value", [1, 10, 101, -1])
def test_invalid_color_temp(value: int) -> None:
    with pytest.raises(InvalidCommandError):
        LampCommand(color_temp=value)


@pytest.mark.parametrize(("h", "s"), [(0, 0), (360, 100), (120, 50)])
def test_valid_color(h: int, s: int) -> None:
    assert Color(h=h, s=s).h == h


@pytest.mark.parametrize(("h", "s"), [(-1, 0), (361, 0), (0, -1), (0, 101)])
def test_invalid_color(h: int, s: int) -> None:
    with pytest.raises(InvalidCommandError):
        Color(h=h, s=s)


def test_brightness_zero_with_power_true_is_contradictory() -> None:
    with pytest.raises(InvalidCommandError):
        LampCommand(power=True, brightness=0)


def test_color_and_color_temp_are_mutually_exclusive() -> None:
    with pytest.raises(InvalidCommandError):
        LampCommand(color=Color(h=1, s=1), color_temp=50)


def test_empty_command_is_invalid() -> None:
    with pytest.raises(InvalidCommandError):
        LampCommand()
