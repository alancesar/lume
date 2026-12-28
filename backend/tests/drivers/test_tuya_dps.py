"""Pure conversions between the normalized model and Tuya data points."""

from typing import Any

import pytest

from smarthouse.drivers import (
    BRIGHTNESS_STEPS,
    COLOR_TEMP_STEPS,
    Color,
    DriverError,
    LampCommand,
    LampState,
)
from smarthouse.drivers.tuya_dps import (
    BRIGHTNESS_TO_TUYA,
    COLOR_TEMP_TO_TUYA,
    KELVIN_BY_TEMP_STEP,
    SCALE_MAX,
    brightness_from_tuya,
    brightness_to_tuya,
    color_temp_from_tuya,
    color_temp_to_tuya,
    decode_colour,
    detect_profile,
    dps_for_command,
    encode_colour,
    state_from_dps,
)

B_WHITE: dict[str, Any] = {"20": True, "21": "white", "22": 500, "23": 342, "24": "000003e803e8"}
A_WHITE: dict[str, Any] = {"1": True, "2": "white", "3": 128, "4": 87, "5": "ff00000000ffff"}
C_WHITE: dict[str, Any] = {"1": True, "2": 255, "3": 0}


def test_brightness_tables() -> None:
    assert BRIGHTNESS_TO_TUYA["v2"] == {1: 10, 25: 250, 50: 500, 75: 750, 100: 1000}
    assert BRIGHTNESS_TO_TUYA["v1"] == {1: 25, 25: 64, 50: 128, 75: 191, 100: 255}


def test_kelvin_and_temperature_tables() -> None:
    assert KELVIN_BY_TEMP_STEP == {0: 2700, 25: 3000, 50: 4000, 75: 5000, 100: 6500}
    assert COLOR_TEMP_TO_TUYA["v2"] == {0: 0, 25: 79, 50: 342, 75: 605, 100: 1000}
    assert COLOR_TEMP_TO_TUYA["v1"] == {0: 0, 25: 20, 50: 87, 75: 154, 100: 255}


@pytest.mark.parametrize("scale", ["v1", "v2"])
def test_steps_round_trip_both_scales(scale: str) -> None:
    for step in BRIGHTNESS_STEPS:
        assert brightness_from_tuya(brightness_to_tuya(step, scale), scale) == step  # type: ignore[arg-type]
    for step in COLOR_TEMP_STEPS:
        assert color_temp_from_tuya(color_temp_to_tuya(step, scale), scale) == step  # type: ignore[arg-type]


@pytest.mark.parametrize("scale", ["v1", "v2"])
def test_every_raw_value_snaps_to_a_step(scale: str) -> None:
    for raw in range(SCALE_MAX[scale] + 1):  # type: ignore[index]
        assert brightness_from_tuya(raw, scale) in BRIGHTNESS_STEPS  # type: ignore[arg-type]
        assert color_temp_from_tuya(raw, scale) in COLOR_TEMP_STEPS  # type: ignore[arg-type]


def test_nearest_step_ties_go_to_the_lower_step() -> None:
    assert brightness_from_tuya(375, "v2") == 25  # halfway between 250 and 500
    assert brightness_from_tuya(376, "v2") == 50
    assert brightness_from_tuya(333, "v2") == 25
    assert brightness_from_tuya(0, "v1") == 1  # below the minimum
    assert color_temp_from_tuya(400, "v2") == 50
    assert color_temp_from_tuya(500, "v2") == 75  # 105 from 605, 158 from 342


@pytest.mark.parametrize("scale", ["v1", "v2"])
def test_colour_round_trips(scale: str) -> None:
    for h in range(0, 361, 15):
        for s in range(0, 101):
            for step in (1, 50, 100):
                color, brightness = decode_colour(encode_colour(Color(h, s), step, scale), scale)  # type: ignore[arg-type]
                assert brightness == step
                assert color.s == s
                if s:  # hue is meaningless at zero saturation
                    assert color.h == h


def test_colour_hex_formats() -> None:
    assert encode_colour(Color(120, 50), 100, "v2") == "007801f403e8"
    assert encode_colour(Color(0, 100), 100, "v1") == "ff00000000ffff"
    color, brightness = decode_colour("ff0000", "v1")  # rgb-only form
    assert (color, brightness) == (Color(0, 100), 100)


@pytest.mark.parametrize("bad", ["", "zz", "01690000", "0169000003e8", "000004b003e8"])
def test_bad_colour_is_a_driver_error(bad: str) -> None:
    with pytest.raises(DriverError):
        decode_colour(bad, "v2")


def test_detect_profile() -> None:
    assert detect_profile(B_WHITE).scale == "v2"
    assert detect_profile(A_WHITE).bulb_type == "A"
    assert detect_profile(C_WHITE).bulb_type == "C"
    assert detect_profile(C_WHITE).colour is None
    assert detect_profile({"20": True, "21": "white"}).colourtemp is None  # DP absent


@pytest.mark.parametrize("dps", [{}, {"7": 1}, {"1": True, "20": True, "21": "white"}])
def test_unknown_layout_is_a_driver_error(dps: dict[str, Any]) -> None:
    with pytest.raises(DriverError):
        detect_profile(dps)


def test_state_from_dps_white() -> None:
    state = state_from_dps(B_WHITE, detect_profile(B_WHITE))
    assert state == LampState(
        True, 50, 50, None, "white", True, supports_color=True, supports_color_temp=True
    )
    state = state_from_dps(A_WHITE, detect_profile(A_WHITE))
    assert state == LampState(
        True, 50, 50, None, "white", True, supports_color=True, supports_color_temp=True
    )
    state = state_from_dps(C_WHITE, detect_profile(C_WHITE))
    assert state == LampState(
        True, 100, 0, None, "white", True, supports_color=False, supports_color_temp=True
    )


@pytest.mark.parametrize(
    ("dps", "expected"),
    [
        (A_WHITE, True),
        ({"20": True, "21": "white", "22": 500, "23": 342, "24": "000003e803e8"}, True),
        (C_WHITE, False),
        ({k: v for k, v in A_WHITE.items() if k != "5"}, False),  # type A without colour DP
        ({"20": True, "21": "white", "22": 500, "23": 342}, False),  # type B without colour DP
    ],
)
def test_supports_color_follows_the_profile(dps: dict[str, Any], expected: bool) -> None:
    assert state_from_dps(dps, detect_profile(dps)).supports_color is expected


@pytest.mark.parametrize(
    ("dps", "expected"),
    [
        (A_WHITE, True),
        (B_WHITE, True),
        (C_WHITE, True),
        ({"20": True, "21": "white", "22": 500}, False),  # filament bulb (category dsd)
        ({"20": True, "21": "white", "22": 500, "24": "000003e803e8"}, False),
        ({"20": True, "21": "colour", "22": 500, "24": "000003e803e8"}, False),
        ({"1": True, "2": 255}, False),
    ],
)
def test_supports_color_temp_follows_the_profile(dps: dict[str, Any], expected: bool) -> None:
    assert state_from_dps(dps, detect_profile(dps)).supports_color_temp is expected


def test_state_from_dps_colour_takes_brightness_from_value() -> None:
    dps = {**B_WHITE, "21": "colour", "24": encode_colour(Color(200, 80), 25, "v2")}
    state = state_from_dps(dps, detect_profile(dps))
    assert state == LampState(
        True, 25, 50, Color(200, 80), "color", True, supports_color=True, supports_color_temp=True
    )


@pytest.mark.parametrize("mode", ["scene", "music", "scene_1"])
def test_scene_and_music_are_reported_as_white(mode: str) -> None:
    dps = {**B_WHITE, "21": mode}
    assert state_from_dps(dps, detect_profile(dps)).mode == "white"


def test_reported_state_is_always_on_steps() -> None:
    for raw in range(0, 1001, 7):
        dps = {**B_WHITE, "22": raw, "23": raw}
        state = state_from_dps(dps, detect_profile(dps))
        assert state.brightness in BRIGHTNESS_STEPS
        assert state.color_temp in COLOR_TEMP_STEPS


def test_missing_temperature_reports_neutral() -> None:
    dps = {"20": True, "21": "white", "22": 1000}
    assert state_from_dps(dps, detect_profile(dps)).color_temp == 50


@pytest.mark.parametrize(
    "patch",
    [{"20": "yes"}, {"22": None}, {"22": "500"}, {"22": True}, {"21": 3}, {"23": "x"}],
)
def test_unexpected_payload_is_a_driver_error(patch: dict[str, Any]) -> None:
    dps = {**B_WHITE, **patch}
    with pytest.raises(DriverError):
        state_from_dps(dps, detect_profile(dps))


def test_colour_mode_without_colour_dp_is_a_driver_error() -> None:
    dps = {"20": True, "21": "colour", "22": 500}
    with pytest.raises(DriverError):
        state_from_dps(dps, detect_profile(dps))


def _cmd(dps: dict[str, Any], command: LampCommand) -> dict[str, Any]:
    profile = detect_profile(dps)
    return dps_for_command(state_from_dps(dps, profile), profile, command)


def test_command_power_off() -> None:
    assert _cmd(B_WHITE, LampCommand(power=False)) == {"20": False}
    assert _cmd(B_WHITE, LampCommand(brightness=0)) == {"20": False}


def test_command_full_white_on_both_scales() -> None:
    full = LampCommand(power=True, brightness=75, color_temp=75)
    assert _cmd(B_WHITE, full) == {"20": True, "21": "white", "22": 750, "23": 605}
    assert _cmd(A_WHITE, full) == {"1": True, "2": "white", "3": 191, "4": 154}
    assert _cmd(C_WHITE, full) == {"1": True, "2": 191, "3": 154}


def test_command_colour() -> None:
    command = LampCommand(power=True, brightness=50, color=Color(120, 50))
    assert _cmd(B_WHITE, command) == {"20": True, "21": "colour", "24": "007801f401f4"}


def test_command_brightness_in_colour_mode_changes_the_value() -> None:
    dps = {**B_WHITE, "21": "colour", "24": encode_colour(Color(120, 50), 100, "v2")}
    assert _cmd(dps, LampCommand(brightness=25)) == {
        "20": True,
        "21": "colour",
        "24": "007801f400fa",
    }


def test_command_brightness_in_scene_switches_to_white() -> None:
    dps = {**B_WHITE, "21": "scene"}
    assert _cmd(dps, LampCommand(brightness=25)) == {"20": True, "21": "white", "22": 250}


def test_command_power_on_only() -> None:
    assert _cmd({**B_WHITE, "20": False}, LampCommand(power=True)) == {"20": True}


def test_colour_on_a_lamp_without_colour_is_a_driver_error() -> None:
    with pytest.raises(DriverError):
        _cmd(C_WHITE, LampCommand(color=Color(10, 10)))


def test_temperature_on_a_lamp_without_cct_only_sets_brightness() -> None:
    dps = {"20": True, "21": "white", "22": 1000}
    assert _cmd(dps, LampCommand(brightness=50, color_temp=0)) == {
        "20": True,
        "21": "white",
        "22": 500,
    }


B_COLOUR: dict[str, Any] = {"20": True, "21": "colour", "22": 500, "23": 0, "24": "007803e802ee"}
A_COLOUR: dict[str, Any] = {"1": True, "2": "colour", "3": 128, "4": 0, "5": "ffff0000783ebf"}


@pytest.mark.parametrize(
    ("dps", "expected"),
    [
        ({**B_COLOUR, "20": False}, {"20": True, "21": "white", "22": 750, "23": 605}),
        ({**A_COLOUR, "1": False}, {"1": True, "2": "white", "3": 191, "4": 154}),
    ],
)
def test_power_on_with_temperature_from_colour_mode_switches_to_white(
    dps: dict[str, Any], expected: dict[str, Any]
) -> None:
    """The CommandService power-on payload: brightness + color_temp means white."""
    assert _cmd(dps, LampCommand(power=True, brightness=75, color_temp=75)) == expected


B_RED = encode_colour(Color(0, 100), 50, "v2")
B_RED_DIM = encode_colour(Color(0, 100), 25, "v2")
B_GREEN = encode_colour(Color(120, 50), 50, "v2")
B_GREEN_DIM = encode_colour(Color(120, 50), 25, "v2")
WHITE_25 = {"20": True, "21": "white", "22": 250}


@pytest.mark.parametrize(
    ("mode", "command", "expected"),
    [
        # current mode white
        ("white", LampCommand(power=True), {"20": True}),
        ("white", LampCommand(power=False), {"20": False}),
        ("white", LampCommand(brightness=0), {"20": False}),
        ("white", LampCommand(brightness=25), WHITE_25),
        ("white", LampCommand(color_temp=75), {"20": True, "21": "white", "22": 500, "23": 605}),
        ("white", LampCommand(brightness=25, color_temp=75), {**WHITE_25, "23": 605}),
        ("white", LampCommand(color=Color(120, 50)), {"20": True, "21": "colour", "24": B_GREEN}),
        (
            "white",
            LampCommand(brightness=25, color=Color(120, 50)),
            {"20": True, "21": "colour", "24": B_GREEN_DIM},
        ),
        # current mode colour (red)
        ("colour", LampCommand(power=True), {"20": True}),
        ("colour", LampCommand(power=False), {"20": False}),
        ("colour", LampCommand(brightness=0), {"20": False}),
        ("colour", LampCommand(brightness=25), {"20": True, "21": "colour", "24": B_RED_DIM}),
        ("colour", LampCommand(color_temp=75), {"20": True, "21": "white", "22": 500, "23": 605}),
        ("colour", LampCommand(brightness=25, color_temp=75), {**WHITE_25, "23": 605}),
        ("colour", LampCommand(color=Color(120, 50)), {"20": True, "21": "colour", "24": B_GREEN}),
        (
            "colour",
            LampCommand(power=True, brightness=25, color=Color(120, 50)),
            {"20": True, "21": "colour", "24": B_GREEN_DIM},
        ),
        # current mode scene: reported as white
        ("scene", LampCommand(power=True), {"20": True}),
        ("scene", LampCommand(brightness=25), WHITE_25),
        ("scene", LampCommand(color_temp=75), {"20": True, "21": "white", "22": 500, "23": 605}),
        ("scene", LampCommand(color=Color(120, 50)), {"20": True, "21": "colour", "24": B_GREEN}),
    ],
)
def test_every_command_shape_by_current_mode(
    mode: str, command: LampCommand, expected: dict[str, Any]
) -> None:
    dps = {"20": True, "21": mode, "22": 500, "23": 342, "24": B_RED}
    assert _cmd(dps, command) == expected
