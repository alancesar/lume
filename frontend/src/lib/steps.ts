// Presentation names of the brightness steps (PRD 01 section 5). The API only
// trades numbers; the UI shows the name and never the number or a percentage.

import type { Lamp } from '@/api/types'

export const BRIGHTNESS_STEPS = [
  { value: 1, name: 'Noturna' },
  { value: 25, name: 'Repouso' },
  { value: 50, name: 'Ambiente' },
  { value: 75, name: 'Leitura' },
  { value: 100, name: 'Atividade' },
] as const

/** The name of the step nearest to `value` (ties go to the lower step). */
export function brightnessStepName(value: number): string {
  let best: (typeof BRIGHTNESS_STEPS)[number] = BRIGHTNESS_STEPS[0]
  for (const step of BRIGHTNESS_STEPS) {
    if (Math.abs(step.value - value) < Math.abs(best.value - value)) best = step
  }
  return best.name
}

/** The status shown on a lamp row: "Offline", "Apagada" or the brightness step name. */
export function lampStatusLabel(lamp: Lamp): string {
  if (!lamp.online) return 'Offline'
  if (!lamp.power) return 'Apagada'
  return brightnessStepName(lamp.brightness)
}
