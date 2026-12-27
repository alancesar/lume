import { describe, expect, it } from 'vitest'
import type { Lamp, Room } from '@/api/types'
import { applyOverlay, isEmptyCommand, mergeCommand, withOverlays } from './command'

const base: Lamp = {
  id: 'teto',
  name: 'Teto',
  online: true,
  power: true,
  brightness: 50,
  color_temp: 50,
  color: null,
  mode: 'white',
  supports_color: true,
  last_color: null,
}

describe('mergeCommand', () => {
  it('later fields win', () => {
    expect(mergeCommand({ brightness: 25 }, { brightness: 75, power: true })).toEqual({
      brightness: 75,
      power: true,
    })
  })

  it('never keeps color together with color_temp (ADR-09): the last one wins', () => {
    expect(mergeCommand({ color: { h: 1, s: 2 }, brightness: 1 }, { color_temp: 25 })).toEqual({
      color_temp: 25,
      brightness: 1,
    })
    expect(mergeCommand({ color_temp: 25 }, { color: { h: 1, s: 2 } })).toEqual({
      color: { h: 1, s: 2 },
    })
  })

  it('isEmptyCommand', () => {
    expect(isEmptyCommand({})).toBe(true)
    expect(isEmptyCommand({ power: false })).toBe(false)
  })
})

describe('applyOverlay', () => {
  it('returns the lamp untouched without an overlay', () => {
    expect(applyOverlay(base, undefined)).toBe(base)
    expect(applyOverlay(base, {})).toEqual(base)
  })

  it('applies power and brightness', () => {
    expect(applyOverlay(base, { power: false, brightness: 1 })).toEqual({
      ...base,
      power: false,
      brightness: 1,
    })
  })

  it('color switches to color mode; color_temp to white mode', () => {
    const colored = applyOverlay(base, { color: { h: 30, s: 100 } })
    expect(colored).toMatchObject({ mode: 'color', color: { h: 30, s: 100 } })
    expect(applyOverlay({ ...colored }, { color_temp: 75 })).toMatchObject({
      mode: 'white',
      color_temp: 75,
    })
  })

  it('withOverlays patches only the lamps that have one', () => {
    const rooms: Room[] = [{ id: 'sala', name: 'Sala', icon: null, lamps: [base], groups: [] }]
    expect(withOverlays(rooms, {})).toBe(rooms)
    expect(withOverlays(rooms, { teto: { brightness: 100 } })[0]!.lamps[0]!.brightness).toBe(100)
    expect(withOverlays(rooms, { other: { brightness: 100 } })[0]!.lamps[0]).toBe(base)
  })
})
