"""Conversion between the normalized model and Tuya bulb data points (DPs).

Pure functions, no I/O; `TinyTuyaDriver` is the only user. This is the single
place that knows Tuya scales (PRD 01 section 5, ADR-01).

Bulb layouts (same detection rules as tinytuya's ``BulbDevice.detect_bulb``):

- Type A: DPs 1 switch, 2 mode, 3 brightness, 4 temperature, 5 colour.
- Type B: DPs 20 switch, 21 mode, 22 brightness, 23 temperature, 24 colour.
- Type C: DPs 1 switch, 2 brightness, 3 temperature; no mode, no colour.

Scales. The issue's "v1 10-1000, v2" wording was read as Tuya's DP schemas:
``v1`` (types A and C) uses brightness 25-255, temperature 0-255 and the
``rgb8`` colour hex (``rrggbbhhhhssvv``); ``v2`` (type B) uses brightness
10-1000, temperature 0-1000 and ``hsv16`` (``hhhhssssvvvv``).

Reading: every reported value is snapped to the nearest allowed step (ties go
to the lower step), so the driver never reports a non-step brightness or
temperature. In colour mode the brightness comes from the colour's V. Scene and
music modes are reported as ``white`` from the brightness/temperature DPs; the
next command sets the mode explicitly. A lamp without a temperature DP reports
``DEFAULT_COLOR_TEMP`` and ``supports_color_temp`` false. ``supports_color`` is
true only when the profile has both the mode and the colour DP (types A and B;
never type C), the same rule
`dps_for_command` uses to reject a colour command. Anything else unexpected is a `TuyaPayloadError`
(a `DriverError`: the API answers 502).
"""

import colorsys
from collections.abc import Mapping
from dataclasses import dataclass, replace
from typing import Any, Literal

from smarthouse.drivers.models import (
    COLOR_TEMP_STEPS,
    Color,
    DriverError,
    LampCommand,
    LampState,
)

Scale = Literal["v1", "v2"]
BulbType = Literal["A", "B", "C"]


class TuyaPayloadError(DriverError):
    """The lamp answered with data points this driver cannot interpret."""


SCALE_MAX: dict[Scale, int] = {"v1": 255, "v2": 1000}

BRIGHTNESS_TO_TUYA: dict[Scale, dict[int, int]] = {
    "v1": {1: 25, 25: 64, 50: 128, 75: 191, 100: 255},
    "v2": {1: 10, 25: 250, 50: 500, 75: 750, 100: 1000},
}

# Target colour temperature per step. TUNE ON THE REAL LAMP IN STAGE 4: both
# this table and the lamp's range below are guesses for a common 2700-6500 K
# bulb. Tuya takes a relative value (0 = warmest), not Kelvin.
KELVIN_BY_TEMP_STEP: dict[int, int] = {0: 2700, 25: 3000, 50: 4000, 75: 5000, 100: 6500}
LAMP_WARMEST_KELVIN = 2700
LAMP_COOLEST_KELVIN = 6500

DEFAULT_COLOR_TEMP = 50  # reported by lamps without a temperature DP


def _kelvin_to_tuya(kelvin: int, scale: Scale) -> int:
    span = LAMP_COOLEST_KELVIN - LAMP_WARMEST_KELVIN
    return round((kelvin - LAMP_WARMEST_KELVIN) / span * SCALE_MAX[scale])


COLOR_TEMP_TO_TUYA: dict[Scale, dict[int, int]] = {
    scale: {step: _kelvin_to_tuya(KELVIN_BY_TEMP_STEP[step], scale) for step in COLOR_TEMP_STEPS}
    for scale in ("v1", "v2")
}


@dataclass(frozen=True)
class BulbProfile:
    """Which DP holds what for one lamp; None when the lamp lacks the feature."""

    bulb_type: BulbType
    scale: Scale
    switch: str
    mode: str | None
    brightness: str | None
    colourtemp: str | None
    colour: str | None


_LAYOUTS: dict[BulbType, BulbProfile] = {
    "A": BulbProfile("A", "v1", "1", "2", "3", "4", "5"),
    "B": BulbProfile("B", "v2", "20", "21", "22", "23", "24"),
    "C": BulbProfile("C", "v1", "1", None, "2", "3", None),
}


def detect_profile(dps: Mapping[str, Any]) -> BulbProfile:
    """The lamp's layout from the DPs it reports; optional DPs it lacks become None."""
    if "20" in dps and "1" in dps:
        raise TuyaPayloadError("device reports DPs 1 and 20: not a supported bulb")
    if "20" in dps and "21" in dps:
        bulb_type: BulbType = "B"
    elif "1" in dps and "2" in dps:
        bulb_type = "A" if isinstance(dps["2"], str) else "C"
    else:
        raise TuyaPayloadError("device DPs do not match a supported bulb layout")
    layout = _LAYOUTS[bulb_type]

    def present(dp: str | None) -> str | None:
        return dp if dp is not None and dp in dps else None

    return replace(
        layout,
        brightness=present(layout.brightness),
        colourtemp=present(layout.colourtemp),
        colour=present(layout.colour),
    )


def _nearest(value: int, table: Mapping[int, int]) -> int:
    best: int | None = None
    for step, raw in sorted(table.items()):
        if best is None or abs(raw - value) < abs(table[best] - value):
            best = step
    assert best is not None
    return best


def brightness_to_tuya(step: int, scale: Scale) -> int:
    return BRIGHTNESS_TO_TUYA[scale][step]


def brightness_from_tuya(value: int, scale: Scale) -> int:
    return _nearest(value, BRIGHTNESS_TO_TUYA[scale])


def color_temp_to_tuya(step: int, scale: Scale) -> int:
    return COLOR_TEMP_TO_TUYA[scale][step]


def color_temp_from_tuya(value: int, scale: Scale) -> int:
    return _nearest(value, COLOR_TEMP_TO_TUYA[scale])


def encode_colour(color: Color, brightness: int, scale: Scale) -> str:
    """Colour hex for `color` at brightness step `brightness` (the V component)."""
    value = brightness_to_tuya(brightness, scale)
    if scale == "v2":
        return f"{color.h:04x}{color.s * 10:04x}{value:04x}"
    r, g, b = colorsys.hsv_to_rgb(color.h / 360, color.s / 100, value / 255)
    rgb = f"{round(r * 255):02x}{round(g * 255):02x}{round(b * 255):02x}"
    return f"{rgb}{color.h:04x}{round(color.s * 2.55):02x}{value:02x}"


def decode_colour(hexvalue: str, scale: Scale) -> tuple[Color, int]:
    """(colour, brightness step) from a colour hex; malformed is TuyaPayloadError."""
    try:
        if scale == "v2":
            if len(hexvalue) != 12:
                raise ValueError("hsv16 needs 12 hex digits")
            h, s_raw, v_raw = (int(hexvalue[i : i + 4], 16) for i in (0, 4, 8))
            if h > 360 or s_raw > 1000 or v_raw > 1000:
                raise ValueError("hsv16 component out of range")
            s = round(s_raw / 10)
        elif len(hexvalue) == 14:
            h, s_raw, v_raw = (int(hexvalue[a:b], 16) for a, b in ((6, 10), (10, 12), (12, 14)))
            if h > 360:
                raise ValueError("rgb8 hue out of range")
            s = round(s_raw / 2.55)
        elif len(hexvalue) == 6:
            r, g, b = (int(hexvalue[i : i + 2], 16) / 255 for i in (0, 2, 4))
            hf, sf, vf = colorsys.rgb_to_hsv(r, g, b)
            h, s, v_raw = round(hf * 360), round(sf * 100), round(vf * 255)
        else:
            raise ValueError("rgb8 needs 6 or 14 hex digits")
        return Color(h, s), brightness_from_tuya(v_raw, scale)
    except ValueError:  # includes InvalidCommandError from Color
        raise TuyaPayloadError("unexpected colour value from the lamp") from None


def _int_dp(dps: Mapping[str, Any], dp: str) -> int:
    value = dps.get(dp)
    if not isinstance(value, int) or isinstance(value, bool):
        raise TuyaPayloadError(f"DP {dp} is not an integer")
    return value


def state_from_dps(dps: Mapping[str, Any], profile: BulbProfile) -> LampState:
    """Normalized state; brightness and temperature are always allowed steps."""
    power = dps.get(profile.switch)
    if not isinstance(power, bool):
        raise TuyaPayloadError(f"DP {profile.switch} (switch) is not a boolean")
    mode = dps.get(profile.mode, "white") if profile.mode else "white"
    if not isinstance(mode, str):
        raise TuyaPayloadError(f"DP {profile.mode} (mode) is not a string")
    color_temp = DEFAULT_COLOR_TEMP
    if profile.colourtemp is not None:
        color_temp = color_temp_from_tuya(_int_dp(dps, profile.colourtemp), profile.scale)
    supports_color = profile.mode is not None and profile.colour is not None
    supports_color_temp = profile.colourtemp is not None
    if mode == "colour":
        colour = dps.get(profile.colour) if profile.colour else None
        if not isinstance(colour, str):
            raise TuyaPayloadError("lamp is in colour mode without a colour DP")
        color, brightness = decode_colour(colour, profile.scale)
        return LampState(
            power,
            brightness,
            color_temp,
            color,
            "color",
            online=True,
            supports_color=True,
            supports_color_temp=supports_color_temp,
        )
    if profile.brightness is None:
        raise TuyaPayloadError("lamp reports no brightness DP")
    brightness = brightness_from_tuya(_int_dp(dps, profile.brightness), profile.scale)
    return LampState(
        power,
        brightness,
        color_temp,
        None,
        "white",
        online=True,
        supports_color=supports_color,
        supports_color_temp=supports_color_temp,
    )


def dps_for_command(
    current: LampState, profile: BulbProfile, command: LampCommand
) -> dict[str, Any]:
    """The DPs to send so the lamp ends in `current` updated by `command`.

    Off only sends the switch: desired values while off are kept by the
    `CommandService`, not on the lamp. A command with ``color`` selects colour;
    one with ``color_temp`` always selects white (also from colour mode, as in
    the power-on payload). A brightness-only change in colour mode re-sends the
    colour with a new V; in any other mode it selects white. A bare power
    change only sends the switch.
    """
    power = current.power if command.power is None else command.power
    if command.brightness == 0:
        power = False
    if not power:
        return {profile.switch: False}
    out: dict[str, Any] = {profile.switch: True}
    brightness = command.brightness or current.brightness
    if command.color is not None:
        if profile.colour is None or profile.mode is None:
            raise DriverError("lamp does not support colour")
        out[profile.mode] = "colour"
        out[profile.colour] = encode_colour(command.color, brightness, profile.scale)
    elif (
        command.brightness
        and command.color_temp is None
        and current.mode == "color"
        and current.color is not None
    ):
        assert profile.mode is not None and profile.colour is not None
        out[profile.mode] = "colour"
        out[profile.colour] = encode_colour(current.color, brightness, profile.scale)
    elif command.color_temp is not None or command.brightness:
        if profile.brightness is None:
            raise DriverError("lamp does not support brightness")
        if profile.mode is not None:
            out[profile.mode] = "white"
        out[profile.brightness] = brightness_to_tuya(brightness, profile.scale)
        if command.color_temp is not None and profile.colourtemp is not None:
            out[profile.colourtemp] = color_temp_to_tuya(command.color_temp, profile.scale)
    return out
