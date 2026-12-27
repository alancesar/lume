import { describe, expect, it } from 'vitest'
import type { Lamp, Room } from '@/api/types'
import {
  DEFAULT_COLOR,
  footerSummary,
  lampLight,
  lightState,
  roomLights,
  scopeSummary,
  withLightOverlays,
  type Light,
} from './light'

function lamp(id: string, patch: Partial<Lamp> = {}): Lamp {
  return {
    id,
    name: id,
    online: true,
    power: true,
    brightness: 50,
    color_temp: 50,
    color: null,
    mode: 'white',
    supports_color: true,
    supports_color_temp: true,
    last_color: null,
    ...patch,
  }
}

const purple = { h: 268, s: 62 }
const green = { h: 160, s: 63 }
const colored = (color = purple): Partial<Lamp> => ({ mode: 'color', color, last_color: color })
const off = { power: false }
const offline = { online: false }

function group(...lamps: Lamp[]): Light {
  return { kind: 'group', key: 'group:teto', id: 'teto', name: 'Teto', lamps }
}
const state = (...lamps: Lamp[]) => lightState(group(...lamps))

describe('roomLights', () => {
  it('lists the groups first, then the lamps without a group, each in the YAML order', () => {
    const room: Room = {
      id: 'sala',
      name: 'Sala',
      icon: null,
      lamps: [lamp('corredor'), lamp('a'), lamp('b'), lamp('c'), lamp('mesa')],
      groups: [
        { id: 'teto', name: 'Teto', lamps: ['c', 'a'] },
        { id: 'corredor', name: 'Abajures', lamps: ['b'] },
      ],
    }
    const lights = roomLights(room)
    // A group may share its id with a lamp: the keys still differ.
    expect(lights.map((l) => l.key)).toEqual([
      'group:teto',
      'group:corredor',
      'lamp:corredor',
      'lamp:mesa',
    ])
    expect(lights[0]!.lamps.map((l) => l.id)).toEqual(['c', 'a'])
  })
})

describe('lightState', () => {
  it('is on when any online lamp is lit; offline lamps never count', () => {
    expect(state(lamp('a', off), lamp('b')).status).toBe('on')
    expect(state(lamp('a', off), lamp('b', offline)).status).toBe('off')
    expect(state(lamp('a', offline), lamp('b', offline)).status).toBe('offline')
  })

  it('shows the highest brightness and temperature steps among the lit lamps', () => {
    const s = state(
      lamp('a', { brightness: 25, color_temp: 75 }),
      lamp('b', { brightness: 75, color_temp: 0 }),
      lamp('c', { ...off, brightness: 100, color_temp: 100 }),
      lamp('d', { ...offline, brightness: 100, color_temp: 100 }),
    )
    expect(s).toMatchObject({ brightness: 75, colorTemp: 75, mode: 'white' })
    expect(s).toMatchObject({ mixedBrightness: true, mixedLight: true })
  })

  it('has no mixed values when the lit lamps agree, whatever the others keep', () => {
    const s = state(lamp('a'), lamp('b'), lamp('c', { ...off, brightness: 1, ...colored() }))
    expect(s).toMatchObject({ mixedBrightness: false, mixedLight: false })
  })

  it('with none lit, applies the same rules to the online lamps', () => {
    const s = state(
      lamp('a', { ...off, brightness: 1 }),
      lamp('b', { ...off, brightness: 50 }),
      lamp('c', { ...offline, brightness: 100 }),
    )
    expect(s).toMatchObject({ status: 'off', brightness: 50, mixedBrightness: true })
  })

  it('takes the mode and the color from the first lit lamp, in the order of the group', () => {
    const s = state(lamp('a', off), lamp('b', colored(green)), lamp('c', colored()), lamp('d'))
    expect(s).toMatchObject({ mode: 'color', color: green, mixedLight: true })
    expect(state(lamp('a'), lamp('b', colored()))).toMatchObject({
      mode: 'white',
      mixedLight: true,
    })
    expect(state(lamp('a', colored()), lamp('b', colored()))).toMatchObject({ mixedLight: false })
  })

  it('takes the temperature only from the lit lamps in white mode, if there is one', () => {
    const cold = lamp('a', { ...colored(), color_temp: 100 })
    expect(state(cold, lamp('b', { color_temp: 25 })).colorTemp).toBe(25)
    // All in color: the step kept by the lamps, to go back to white.
    expect(state(cold, lamp('b', { ...colored(), color_temp: 25 })).colorTemp).toBe(100)
  })

  it('offers color only when every online lamp supports it', () => {
    const plain = { supports_color: false }
    expect(state(lamp('a'), lamp('b', plain)).supportsColor).toBe(false)
    expect(state(lamp('a'), lamp('b', { ...plain, ...offline })).supportsColor).toBe(true)
    // Without color the light is shown in white, even with a lamp in color mode.
    expect(state(lamp('a', colored()), lamp('b', plain)).mode).toBe('white')
  })

  it('offers temperature only when every online lamp supports it', () => {
    const dim = { supports_color: false, supports_color_temp: false }
    expect(state(lamp('a'), lamp('b', dim))).toMatchObject({
      supportsColor: false,
      supportsColorTemp: false,
    })
    expect(state(lamp('a'), lamp('b', { ...dim, ...offline })).supportsColorTemp).toBe(true)
  })

  it('without color and temperature the tone is the warmest, and temperatures never differ', () => {
    const dim = { supports_color: false, supports_color_temp: false }
    expect(state(lamp('a', { color_temp: 100 }), lamp('b', dim))).toMatchObject({
      colorTemp: 0,
      mixedLight: false,
    })
  })

  it('in white mode, `color` is the last color used, or the default one', () => {
    expect(state(lamp('a', { last_color: green })).color).toEqual(green)
    expect(state(lamp('a'), lamp('b', { last_color: green })).color).toEqual(green)
    expect(state(lamp('a')).color).toEqual(DEFAULT_COLOR)
  })
})

describe('footerSummary', () => {
  it.each([
    [[lamp('a'), lamp('b'), lamp('c')], '3 lâmpadas · 3 acesas'],
    [[lamp('a'), lamp('b'), lamp('c', off)], '3 lâmpadas · 2 acesas · 1 apagada'],
    [[lamp('a'), lamp('b', offline)], '2 lâmpadas · 1 acesa · 1 offline'],
    [
      [lamp('a'), lamp('b', off), lamp('c', off), lamp('d', offline)],
      '4 lâmpadas · 1 acesa · 2 apagadas · 1 offline',
    ],
    [[lamp('a', off), lamp('b', off)], '2 lâmpadas · todas apagadas'],
    [[lamp('a', off), lamp('b', offline)], '2 lâmpadas · 1 apagada · 1 offline'],
    [[lamp('a', offline), lamp('b', offline)], '2 lâmpadas · todas offline'],
    [[lamp('a')], '1 lâmpada · 1 acesa'],
    [[lamp('a', off)], '1 lâmpada · 1 apagada'],
    [[lamp('a', offline)], '1 lâmpada · 1 offline'],
  ])('%#: %s', (lamps, text) => {
    expect(footerSummary(lamps)).toBe(text)
  })
})

describe('scopeSummary', () => {
  it('says which lamps of the group a change reaches', () => {
    expect(scopeSummary(group(lamp('a'), lamp('b', off)), 'Sala')).toBe('Vale para as 2 online')
    expect(scopeSummary(group(lamp('a'), lamp('b'), lamp('c', offline)), 'Sala')).toBe(
      'Vale para as 2 online · 1 offline',
    )
    expect(scopeSummary(group(lamp('a'), lamp('b', offline)), 'Sala')).toBe(
      'Vale para 1 online · 1 offline',
    )
    expect(scopeSummary(group(lamp('a', offline)), 'Sala')).toBe('Todas offline')
  })

  it('names the room and the status of a lamp without a group', () => {
    expect(scopeSummary(lampLight(lamp('a')), 'Sala')).toBe('Sala · online')
    expect(scopeSummary(lampLight(lamp('a', off)), 'Sala')).toBe('Sala · apagada')
    expect(scopeSummary(lampLight(lamp('a', offline)), 'Sala')).toBe('Sala · offline')
  })
})

describe('withLightOverlays', () => {
  const rooms: Room[] = [
    {
      id: 'sala',
      name: 'Sala',
      icon: null,
      lamps: [lamp('teto'), lamp('b', offline), lamp('solta')],
      groups: [{ id: 'teto', name: 'Teto', lamps: ['teto', 'b'] }],
    },
  ]

  it('returns the same rooms without overlays', () => {
    expect(withLightOverlays(rooms, {})).toBe(rooms)
  })

  it('applies a group edit to its online lamps only', () => {
    const [room] = withLightOverlays(rooms, { 'group:teto': { brightness: 100 } })
    expect(room!.lamps.map((l) => l.brightness)).toEqual([100, 50, 50])
  })

  it('applies a lamp edit to that lamp', () => {
    const [room] = withLightOverlays(rooms, { 'lamp:solta': { power: false } })
    expect(room!.lamps.map((l) => l.power)).toEqual([true, true, false])
  })
})
