// Presentation names of the brightness and temperature steps (PRD 01 section 5).
// The API only trades numbers; the UI shows the name and never the number or a
// percentage.

import type { Lamp } from '@/api/types'

export interface Step {
  value: number
  name: string
}

export const BRIGHTNESS_STEPS = [
  { value: 1, name: 'Noturna' },
  { value: 25, name: 'Repouso' },
  { value: 50, name: 'Ambiente' },
  { value: 75, name: 'Leitura' },
  { value: 100, name: 'Atividade' },
] as const satisfies readonly Step[]

/** 0 is the warmest light, not "off". */
export const TEMPERATURE_STEPS = [
  { value: 0, name: 'Quente' },
  { value: 25, name: 'Acolhedora' },
  { value: 50, name: 'Neutra' },
  { value: 75, name: 'Fresca' },
  { value: 100, name: 'Fria' },
] as const satisfies readonly Step[]

/** Brightness fill opacity per step (Paper BrightnessSlider): low steps look darker. */
const BRIGHTNESS_FILL_OPACITY = [0.45, 0.62, 0.78, 0.9, 1] as const

/** The index of the step nearest to `value` (ties go to the lower step). */
export function nearestStepIndex(steps: readonly Step[], value: number): number {
  let best = 0
  steps.forEach((step, index) => {
    if (Math.abs(step.value - value) < Math.abs(steps[best]!.value - value)) best = index
  })
  return best
}

/** The name of the brightness step nearest to `value`. */
export function brightnessStepName(value: number): string {
  return BRIGHTNESS_STEPS[nearestStepIndex(BRIGHTNESS_STEPS, value)]!.name
}

/** The name of the temperature step nearest to `value`. */
export function temperatureStepName(value: number): string {
  return TEMPERATURE_STEPS[nearestStepIndex(TEMPERATURE_STEPS, value)]!.name
}

export function brightnessFillOpacity(value: number): number {
  return BRIGHTNESS_FILL_OPACITY[nearestStepIndex(BRIGHTNESS_STEPS, value)]!
}

/** The status shown on a lamp row: "Offline", "Apagada" or the brightness step name. */
export function lampStatusLabel(lamp: Lamp): string {
  if (!lamp.online) return 'Offline'
  if (!lamp.power) return 'Apagada'
  return brightnessStepName(lamp.brightness)
}
