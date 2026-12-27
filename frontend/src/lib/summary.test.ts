import { describe, expect, it } from 'vitest'
import type { Lamp, Room } from '@/api/types'
import { homeSummary, roomSummary } from './summary'

function lamp(id: string, online: boolean, power: boolean): Lamp {
  return {
    id,
    name: id,
    online,
    power,
    brightness: 50,
    color_temp: 50,
    color: null,
    mode: 'white',
    supports_color: true,
    supports_color_temp: true,
    last_color: null,
  }
}

function room(...lamps: Lamp[]): Room {
  return { id: 'living', name: 'Sala', icon: null, lamps, groups: [] }
}

describe('roomSummary', () => {
  it('counts the lamps that are on out of every lamp', () => {
    expect(roomSummary(room(lamp('a', true, true), lamp('b', true, false)))).toBe('1 de 2 acesas')
  })

  it('adds the offline count, and offline lamps count in the total', () => {
    expect(roomSummary(room(lamp('a', true, true), lamp('b', false, false)))).toBe(
      '1 de 2 acesas · 1 offline',
    )
  })

  it('never counts an offline lamp as on', () => {
    expect(roomSummary(room(lamp('a', true, true), lamp('b', false, true)))).toBe(
      '1 de 2 acesas · 1 offline',
    )
  })

  it('says "Todas apagadas" when every online lamp is off', () => {
    expect(roomSummary(room(lamp('a', true, false), lamp('b', true, false)))).toBe('Todas apagadas')
  })

  it('keeps the offline count after "Todas apagadas"', () => {
    expect(roomSummary(room(lamp('a', true, false), lamp('b', false, true)))).toBe(
      'Todas apagadas · 1 offline',
    )
  })

  it('says "Todas offline" when every lamp is offline', () => {
    expect(roomSummary(room(lamp('a', false, true), lamp('b', false, false)))).toBe('Todas offline')
  })

  it('says "Sem lâmpadas" for an empty room', () => {
    expect(roomSummary(room())).toBe('Sem lâmpadas')
  })
})

describe('roomSummary with groups', () => {
  const group = (id: string) => ({ id, name: id, lamps: [] })
  const lit = [lamp('a', true, true), lamp('b', true, false)]

  it('counts the groups when there is more than one', () => {
    expect(roomSummary({ ...room(...lit), groups: [group('x'), group('y')] })).toBe(
      '1 de 2 acesas · 2 grupos',
    )
    expect(roomSummary({ ...room(...lit), groups: [group('x')] })).toBe('1 de 2 acesas')
  })

  it('gives the place to the offline count', () => {
    const lamps = [...lit, lamp('c', false, false)]
    expect(roomSummary({ ...room(...lamps), groups: [group('x'), group('y')] })).toBe(
      '1 de 3 acesas · 1 offline',
    )
  })
})

describe('homeSummary', () => {
  it('counts online lamps that are on out of every lamp of the house', () => {
    const rooms = [
      room(lamp('a', true, true), lamp('b', true, false)),
      room(lamp('c', false, true)),
      room(),
    ]
    expect(homeSummary(rooms)).toBe('1 de 3 lâmpadas acesas · 1 offline')
  })

  it('omits the offline part when every lamp is online', () => {
    expect(homeSummary([room(lamp('a', true, false))])).toBe('0 de 1 lâmpadas acesas')
  })
})
