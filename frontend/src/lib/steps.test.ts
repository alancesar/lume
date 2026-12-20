import { describe, expect, it } from 'vitest'
import type { Lamp } from '@/api/types'
import { brightnessStepName, lampStatusLabel } from './steps'

const base: Lamp = {
  id: 'ceiling',
  name: 'Teto',
  online: true,
  power: true,
  brightness: 50,
  color_temp: 50,
  color: null,
  mode: 'white',
  supports_color: true,
}

describe('brightnessStepName', () => {
  it.each([
    [1, 'Noturna'],
    [25, 'Repouso'],
    [50, 'Ambiente'],
    [75, 'Leitura'],
    [100, 'Atividade'],
  ])('names step %i as %s', (value, name) => {
    expect(brightnessStepName(value)).toBe(name)
  })

  it.each([
    [0, 'Noturna'],
    [12, 'Noturna'],
    [60, 'Ambiente'],
    [90, 'Atividade'],
    [250, 'Atividade'],
  ])('uses the nearest step for the off-step value %i', (value, name) => {
    expect(brightnessStepName(value)).toBe(name)
  })
})

describe('lampStatusLabel', () => {
  it('shows the step name of a lamp that is on', () => {
    expect(lampStatusLabel({ ...base, brightness: 75 })).toBe('Leitura')
  })

  it('shows "Apagada" for a lamp that is off', () => {
    expect(lampStatusLabel({ ...base, power: false })).toBe('Apagada')
  })

  it('shows "Offline" for an offline lamp, whatever its power', () => {
    expect(lampStatusLabel({ ...base, online: false })).toBe('Offline')
    expect(lampStatusLabel({ ...base, online: false, power: false })).toBe('Offline')
  })
})
