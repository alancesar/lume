// The round button of a card that opens the "Luz" sheet (Paper: LightButton):
// the current tone inside a ring that says what the light can do, every hue or
// only warm to cool.

import { toneStyle } from '@/lamp/sliders'
import { cn } from '@/lib/utils'

// The hues of the ring are the color space itself, not theme colors.
const HUES =
  'conic-gradient(#FF6B6B, #FFD36B 16.67%, #7BE38A 33.33%, #6BC8FF 50%, #A56BFF 66.67%, #FF6BD0 83.33%, #FF6B6B)'
const WHITES =
  'conic-gradient(var(--color-temp-0), var(--color-temp-50) 25%, var(--color-temp-100) 50%, var(--color-temp-50) 75%, var(--color-temp-0))'

const OPACITY = { on: '', off: 'opacity-55', offline: 'opacity-25' } as const

export interface LightButtonProps {
  /** The light's name, for the label. */
  name: string
  status: 'on' | 'off' | 'offline'
  supportsColor: boolean
  /** The current tone as CSS; muted unless the light is on. */
  tone: string
  onClick: () => void
}

export function LightButton({ name, status, supportsColor, tone, onClick }: LightButtonProps) {
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-label={`Ajustar luz de ${name}`}
      disabled={status === 'offline'}
      onClick={onClick}
      className={cn(
        'flex size-11 shrink-0 items-center justify-center rounded-full',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        OPACITY[status],
      )}
      style={{ background: supportsColor ? HUES : WHITES }}
    >
      <span
        aria-hidden
        data-part="tone"
        className="size-[34px] rounded-full border-[3px] border-surface bg-(--tone)"
        style={toneStyle(status === 'on' ? tone : 'var(--color-muted)')}
      />
    </button>
  )
}
