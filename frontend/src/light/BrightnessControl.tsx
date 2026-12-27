// The labelled brightness slider, the same in the card and in the "Luz" sheet,
// and the label row it shares with the temperature.

import { BrightnessSlider } from '@/lamp/sliders'
import { sliderFill } from '@/lib/color'
import { brightnessStepName } from '@/lib/steps'
import type { LightState } from './light'
import { MixedHint } from './MixedHint'

export interface ControlLabelProps {
  label: string
  value: string
  /** The light is on: the value in the foreground color, muted otherwise. */
  lit: boolean
  /** The tooltip text when the lamps differ; null when they agree. */
  hint: string | null
}

export function ControlLabel({ label, value, lit, hint }: ControlLabelProps) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-caption leading-4 font-medium tracking-[0.04em] text-muted">
        {label}
      </span>
      <span className="flex items-center gap-1.5">
        {hint !== null && <MixedHint text={hint} />}
        <span
          className={`text-body leading-[18px] font-medium ${lit ? 'text-foreground' : 'text-muted'}`}
        >
          {value}
        </span>
      </span>
    </div>
  )
}

const MIXED = 'As lâmpadas têm brilhos diferentes. Mover o controle iguala todas.'

export interface BrightnessControlProps {
  state: LightState
  onChange: (brightness: number) => void
}

export function BrightnessControl({ state, onChange }: BrightnessControlProps) {
  const { status, mode, color, colorTemp, brightness, mixedBrightness } = state
  const offline = status === 'offline'
  return (
    <div className={`flex flex-col gap-1.5 ${offline ? 'opacity-40' : ''}`}>
      <ControlLabel
        label="BRILHO"
        value={offline ? 'Offline' : brightnessStepName(brightness)}
        lit={status === 'on'}
        hint={mixedBrightness && !offline ? MIXED : null}
      />
      <BrightnessSlider
        value={brightness}
        mixed={mixedBrightness}
        tone={mode === 'color' ? sliderFill(color) : `var(--color-temp-${colorTemp})`}
        off={status !== 'on'}
        disabled={offline}
        onChange={onChange}
      />
    </div>
  )
}
