// The "Luz" sheet (Paper: LightSheet): stuck to the bottom on mobile, a centered
// dialog on desktop. Opening it sends nothing; "Cor" goes back to the last color
// and "Branco" to the last temperature.
//
// Not a native modal <dialog>: that makes everything outside it inert, and the
// error toasts ("Tentar de novo") live outside. The App makes only the page
// behind it inert, which also keeps the keyboard in here.

import { X } from 'lucide-react'
import { useEffect, useId, useRef, useState, type PointerEvent } from 'react'
import type { LampCommand, Mode } from '@/api/types'
import { ColorWheel } from '@/lamp/ColorWheel'
import { TemperatureSlider } from '@/lamp/sliders'
import { temperatureStepName } from '@/lib/steps'
import { cn } from '@/lib/utils'
import { BrightnessControl, ControlLabel } from './BrightnessControl'
import { lightState, scopeSummary, type Light } from './light'
import { MixedHint } from './MixedHint'
import { ModeToggle } from './ModeToggle'

/** Dragging the sheet down by more than this closes it. */
const CLOSE_DISTANCE = 96

const MIXED_TEMPERATURE = 'As lâmpadas têm temperaturas diferentes. Mover o controle iguala todas.'
const MIXED_COLOR = 'As lâmpadas têm cores diferentes. Escolher uma cor iguala todas.'

export interface LightSheetProps {
  light: Light
  roomName: string
  desktop: boolean
  onClose: () => void
  onCommand: (light: Light, change: LampCommand) => void
}

/** Moves the focus in on open and back to the card of the light on close. */
function useSheetFocus(key: string) {
  const sheet = useRef<HTMLDivElement>(null)
  useEffect(() => {
    sheet.current?.focus()
    return () => {
      const card = document.querySelector<HTMLElement>(`[data-light="${key}"]`)
      card?.querySelector('button')?.focus()
      // Disabled when the light went offline meanwhile.
      if (!card?.contains(document.activeElement)) card?.focus()
    }
  }, [key])
  return sheet
}

/** Mobile: the sheet follows a finger that pulls its header down. */
function useDragToClose(enabled: boolean, onClose: () => void) {
  const start = useRef<number | null>(null)
  const [offset, setOffset] = useState(0)
  const pulled = (event: PointerEvent) => Math.max(0, event.clientY - (start.current ?? 0))
  const release = () => {
    start.current = null
    setOffset(0)
  }
  const handlers = {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (!enabled || (event.target as Element).closest('button')) return
      start.current = event.clientY
      event.currentTarget.setPointerCapture?.(event.pointerId)
    },
    onPointerMove: (event: PointerEvent) => {
      if (start.current !== null) setOffset(pulled(event))
    },
    onPointerUp: (event: PointerEvent) => {
      if (start.current === null) return
      if (pulled(event) > CLOSE_DISTANCE) {
        start.current = null // stays where it is until it closes
        onClose()
      } else release()
    },
    onPointerCancel: release,
  }
  return { offset, handlers }
}

export function LightSheet({ light, roomName, desktop, onClose, onCommand }: LightSheetProps) {
  const titleId = useId()
  const scopeId = useId()
  const sheet = useSheetFocus(light.key)
  const { offset, handlers } = useDragToClose(!desktop, onClose)
  const pressedOutside = useRef(false)
  const state = lightState(light)
  const { status, mode, color, colorTemp, mixedLight } = state
  const off = status !== 'on'
  const offline = status === 'offline'
  const hint = (text: string) => (mixedLight && !offline ? text : null)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const changeMode = (next: Mode) =>
    onCommand(light, next === 'color' ? { color } : { color_temp: colorTemp })

  return (
    <div
      data-part="scrim"
      onPointerDown={(event) => {
        pressedOutside.current = event.target === event.currentTarget
      }}
      onClick={(event) => {
        // Not a slider drag that ended out here.
        if (event.target === event.currentTarget && pressedOutside.current) onClose()
      }}
      className="fixed inset-0 z-40 flex animate-in items-end justify-center bg-background/70 duration-200 fade-in motion-reduce:animate-none lg:items-center light:bg-foreground/45"
    >
      <div
        ref={sheet}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={scopeId}
        tabIndex={-1}
        className={cn(
          'flex max-h-dvh w-full animate-in flex-col gap-5 overflow-y-auto overscroll-contain rounded-t-xl bg-surface px-6 pt-2.5 pb-[34px] text-foreground duration-200 outline-none slide-in-from-bottom motion-reduce:animate-none',
          'lg:w-[440px] lg:rounded-xl lg:p-7 lg:slide-in-from-bottom-4',
          offset === 0 && 'transition-transform',
        )}
        style={offset > 0 ? { transform: `translateY(${offset}px)` } : undefined}
      >
        <div
          data-part="handle"
          className={cn('flex shrink-0 flex-col gap-5', !desktop && 'touch-none')}
          {...handlers}
        >
          {!desktop && (
            <span aria-hidden className="h-[5px] w-9 self-center rounded-[3px] bg-border" />
          )}
          <header className="flex items-center gap-3">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <h2 id={titleId} className="text-title leading-[22px] font-semibold break-words">
                Luz · {light.name}
              </h2>
              <p id={scopeId} className="text-caption leading-4 text-muted">
                {scopeSummary(light, roomName)}
              </p>
            </div>
            <button
              type="button"
              aria-label="Fechar"
              onClick={onClose}
              className="flex size-11 shrink-0 items-center justify-center rounded-full bg-background text-foreground focus-visible:outline-2 focus-visible:outline-accent"
            >
              <X size={18} aria-hidden />
            </button>
          </header>
        </div>
        {state.supportsColor && (
          <div className={cn(offline && 'opacity-40')}>
            <ModeToggle mode={mode} disabled={offline} onChange={changeMode} />
          </div>
        )}
        <BrightnessControl
          state={state}
          onChange={(brightness) => onCommand(light, { brightness })}
        />
        {mode === 'white' && state.supportsColorTemp && (
          <div className={cn('flex flex-col gap-1.5', offline && 'opacity-40')}>
            <ControlLabel
              label="TEMPERATURA"
              value={temperatureStepName(colorTemp)}
              lit={!off}
              hint={hint(MIXED_TEMPERATURE)}
            />
            <TemperatureSlider
              value={colorTemp}
              mixed={mixedLight}
              off={off}
              disabled={offline}
              onChange={(color_temp) => onCommand(light, { color_temp })}
            />
          </div>
        )}
        {mode === 'color' && (
          <ColorWheel
            color={color}
            mixed={mixedLight}
            off={off}
            disabled={offline}
            onChange={(next) => onCommand(light, { color: next })}
            hint={hint(MIXED_COLOR) !== null && <MixedHint text={MIXED_COLOR} />}
          />
        )}
      </div>
    </div>
  )
}
