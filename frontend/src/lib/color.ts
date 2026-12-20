// Color math for the lamp control (PRD 01 section 5; ROADMAP "Decisões de produto").
// Lamps take HSV with the value fixed at 100% ({h: 0..360, s: 0..100}). The wheel
// and the preview dot show that real color; the brightness slider in color mode
// keeps hue and saturation but clamps the HSL lightness to 60..75% so the fill
// stays legible on the dark background with any color.

import type { Color } from '@/api/types'

export interface Hsl {
  h: number
  s: number
  l: number
}

export const FILL_LIGHTNESS = { min: 60, max: 75 } as const

/** Radius of the 248px color wheel. */
export const WHEEL_RADIUS = 124

/** HSV (s, v in 0..100) to HSL (s, l in 0..100); the hue is kept. */
export function hsvToHsl(h: number, s: number, v: number): Hsl {
  const sv = s / 100
  const vv = v / 100
  const l = vv * (1 - sv / 2)
  const sl = l === 0 || l === 1 ? 0 : (vv - l) / Math.min(l, 1 - l)
  return { h, s: round(sl * 100), l: round(l * 100) }
}

export function clampLightness({ h, s, l }: Hsl): Hsl {
  return { h, s, l: Math.min(FILL_LIGHTNESS.max, Math.max(FILL_LIGHTNESS.min, l)) }
}

function css({ h, s, l }: Hsl): string {
  return `hsl(${h} ${s}% ${l}%)`
}

/** The color the lamp shows: hsv(h, s, 100%) as CSS. */
export function realColor({ h, s }: Color): string {
  return css(hsvToHsl(h, s, 100))
}

/** The brightness slider fill in color mode: lightness clamped to 60..75%. */
export function sliderFill({ h, s }: Color): string {
  return css(clampLightness(hsvToHsl(h, s, 100)))
}

/**
 * Center of the thumb for `color`, from the wheel's top-left corner. Hue 0 is at
 * 3 o'clock and grows clockwise (screen y grows downwards); saturation 0 is the
 * center and 100 the edge.
 */
export function colorToPoint({ h, s }: Color, radius = WHEEL_RADIUS): { x: number; y: number } {
  const angle = (h * Math.PI) / 180
  const distance = (s / 100) * radius
  return { x: radius + distance * Math.cos(angle), y: radius + distance * Math.sin(angle) }
}

/** The integer color under a point (from the top-left corner); outside the disc is s=100. */
export function pointToColor(x: number, y: number, radius = WHEEL_RADIUS): Color {
  const dx = x - radius
  const dy = y - radius
  const distance = Math.hypot(dx, dy)
  const h = (Math.round((Math.atan2(dy, dx) * 180) / Math.PI) + 360) % 360
  const s = Math.round(Math.min(distance / radius, 1) * 100)
  return { h: s === 0 ? 0 : h, s }
}

function round(n: number): number {
  return Math.round(n * 10) / 10
}
