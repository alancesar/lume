import { describe, expect, it } from 'vitest'
import type { Lamp } from '@/api/types'
import {
  BRIGHTNESS_STEPS,
  TEMPERATURE_STEPS,
  brightnessFillOpacity,
  brightnessStepName,
  lampStatusLabel,
  nearestStepIndex,
  temperatureStepName,
} from './steps'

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
  last_color: null,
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

describe('TEMPERATURE_STEPS and temperatureStepName', () => {
  it('has the five named steps, 0 is the warmest (not "off")', () => {
    expect(TEMPERATURE_STEPS.map((s) => [s.value, s.name])).toEqual([
      [0, 'Quente'],
      [25, 'Acolhedora'],
      [50, 'Neutra'],
      [75, 'Fresca'],
      [100, 'Fria'],
    ])
  })

  it.each([
    [0, 'Quente'],
    [25, 'Acolhedora'],
    [50, 'Neutra'],
    [75, 'Fresca'],
    [100, 'Fria'],
    [60, 'Neutra'],
    [63, 'Fresca'],
  ])('names %i as %s', (value, name) => {
    expect(temperatureStepName(value)).toBe(name)
  })
})

describe('nearestStepIndex', () => {
  it.each([
    [1, 0],
    [0, 0],
    [13, 0],
    [14, 1],
    [50, 2],
    [62, 2],
    [63, 3],
    [100, 4],
    [500, 4],
  ])('brightness %i is step index %i (ties go to the lower step)', (value, index) => {
    expect(nearestStepIndex(BRIGHTNESS_STEPS, value)).toBe(index)
  })

  it('works for temperature', () => {
    expect(nearestStepIndex(TEMPERATURE_STEPS, 0)).toBe(0)
    expect(nearestStepIndex(TEMPERATURE_STEPS, 75)).toBe(3)
  })
})

describe('brightnessFillOpacity', () => {
  it.each([
    [1, 0.45],
    [25, 0.62],
    [50, 0.78],
    [75, 0.9],
    [100, 1],
  ])('step %i fills at opacity %f', (value, opacity) => {
    expect(brightnessFillOpacity(value)).toBe(opacity)
  })
})
