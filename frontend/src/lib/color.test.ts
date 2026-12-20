import { describe, expect, it } from 'vitest'
import {
  FILL_LIGHTNESS,
  WHEEL_RADIUS,
  clampLightness,
  colorToPoint,
  hsvToHsl,
  pointToColor,
  realColor,
  sliderFill,
} from './color'

describe('hsvToHsl', () => {
  it.each([
    // [h, s, v] -> [h, s, l]
    [
      [0, 100, 100],
      [0, 100, 50],
    ],
    [
      [30, 0, 100],
      [30, 0, 100],
    ],
    [
      [200, 50, 100],
      [200, 100, 75],
    ],
    [
      [120, 100, 50],
      [120, 100, 25],
    ],
    [
      [0, 0, 0],
      [0, 0, 0],
    ],
  ])('hsv %j is hsl %j', ([h, s, v], [eh, es, el]) => {
    expect(hsvToHsl(h!, s!, v!)).toEqual({ h: eh, s: es, l: el })
  })
})

describe('clampLightness', () => {
  it('keeps hue and saturation and clamps lightness to 60..75', () => {
    expect(FILL_LIGHTNESS).toEqual({ min: 60, max: 75 })
    expect(clampLightness({ h: 10, s: 100, l: 50 })).toEqual({ h: 10, s: 100, l: 60 })
    expect(clampLightness({ h: 10, s: 0, l: 100 })).toEqual({ h: 10, s: 0, l: 75 })
    expect(clampLightness({ h: 10, s: 100, l: 70 })).toEqual({ h: 10, s: 100, l: 70 })
  })
})

describe('realColor and sliderFill', () => {
  it('realColor is the picked hsv(h, s, 100%) as CSS hsl', () => {
    expect(realColor({ h: 200, s: 100 })).toBe('hsl(200 100% 50%)')
    expect(realColor({ h: 200, s: 0 })).toBe('hsl(200 0% 100%)')
    expect(realColor({ h: 15, s: 33 })).toBe('hsl(15 100% 83.5%)')
  })

  it('sliderFill keeps hue and saturation with lightness clamped', () => {
    expect(sliderFill({ h: 200, s: 100 })).toBe('hsl(200 100% 60%)')
    expect(sliderFill({ h: 200, s: 0 })).toBe('hsl(200 0% 75%)')
    expect(sliderFill({ h: 200, s: 60 })).toBe('hsl(200 100% 70%)')
    expect(sliderFill({ h: 200, s: 20 })).toBe('hsl(200 100% 75%)')
  })
})

describe('wheel math', () => {
  const r = WHEEL_RADIUS

  it('is a 248px disc', () => {
    expect(r).toBe(124)
  })

  it('puts saturation 0 at the center', () => {
    const p = colorToPoint({ h: 123, s: 0 })
    expect(p.x).toBeCloseTo(124)
    expect(p.y).toBeCloseTo(124)
  })

  it('puts hue 0 at 3 o clock and turns clockwise (y grows downwards)', () => {
    const east = colorToPoint({ h: 0, s: 100 })
    expect(east.x).toBeCloseTo(248)
    expect(east.y).toBeCloseTo(124)
    const south = colorToPoint({ h: 90, s: 100 })
    expect(south.x).toBeCloseTo(124)
    expect(south.y).toBeCloseTo(248)
    const west = colorToPoint({ h: 180, s: 50 })
    expect(west.x).toBeCloseTo(62)
    expect(west.y).toBeCloseTo(124)
  })

  it('maps a point back to integer hue 0..359 and saturation 0..100', () => {
    expect(pointToColor(r, r)).toEqual({ h: 0, s: 0 })
    expect(pointToColor(2 * r, r)).toEqual({ h: 0, s: 100 })
    expect(pointToColor(r, 2 * r)).toEqual({ h: 90, s: 100 })
    expect(pointToColor(r, 0)).toEqual({ h: 270, s: 100 })
    expect(pointToColor(r / 2, r)).toEqual({ h: 180, s: 50 })
    // Just above the east axis wraps to 359/0, never 360.
    expect(pointToColor(2 * r, r - 0.5).h).toBe(0)
    expect(pointToColor(2 * r, r - 2).h).toBe(359)
  })

  it('clamps points outside the disc to saturation 100', () => {
    expect(pointToColor(r + 500, r)).toEqual({ h: 0, s: 100 })
  })

  it('round-trips', () => {
    for (const color of [
      { h: 30, s: 100 },
      { h: 271, s: 42 },
      { h: 359, s: 7 },
    ]) {
      const p = colorToPoint(color)
      expect(pointToColor(p.x, p.y)).toEqual(color)
    }
  })
})
