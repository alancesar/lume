// BrightnessSlider and TemperatureSlider (Paper components). Both are 5-step
// sliders: 44px tall, 28px track, 44px thumb; a tap or drag snaps to the
// nearest step and the arrow keys move one step. The position of step p
// (0..100) keeps the 44px thumb inside the track: left = p% − p·0.44px.
//
// A touch only counts once it moves sideways or lifts: the Home is a list of
// sliders, and a scroll that starts on one must not change a lamp.
//
// With mixed values (the lamps of a group differ) the step shown is not
// everyone's, so choosing it again is reported too.

import { Lightbulb, Snowflake, Sun, type LucideIcon } from 'lucide-react'
import { useRef, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import {
  BRIGHTNESS_STEPS,
  TEMPERATURE_STEPS,
  brightnessFillOpacity,
  nearestStepIndex,
  type Step,
} from '@/lib/steps'
import { cn } from '@/lib/utils'

const THUMB = 44
/** How far a finger goes sideways before it drags instead of tapping. */
const TOUCH_SLOP = 6

type ToneStyle = CSSProperties & Record<`--${string}`, string>

/** Colors go through `--tone` so the value stays as written (and testable). */
export function toneStyle(tone: string, style: CSSProperties = {}): ToneStyle {
  return { ...style, '--tone': tone }
}

interface Dot {
  className: string
  opacity: number
}

interface StepSliderProps {
  label: string
  steps: readonly Step[]
  value: number
  mixed?: boolean
  disabled: boolean
  onChange: (value: number) => void
  trackClassName?: string
  trackStyle?: CSSProperties
  fill?: { tone: string; opacity: number }
  thumb: { tone: string; opacity: number; icon: LucideIcon; iconClassName: string }
  dot: (index: number, current: number) => Dot
}

function position(index: number): string {
  const p = index * 25
  return `calc(${p}% - ${p * 0.44}px)`
}

function StepSlider({
  label,
  steps,
  value,
  mixed = false,
  disabled,
  onChange,
  trackClassName,
  trackStyle,
  fill,
  thumb,
  dot,
}: StepSliderProps) {
  /** The press in progress: `waiting` is a touch that may still be a scroll. */
  const press = useRef<{ startX: number; waiting: boolean; reported: boolean } | null>(null)
  const current = nearestStepIndex(steps, value)
  const last = steps.length - 1

  /** `settle`: the choice is final, so with mixed values the current step counts. */
  const moveTo = (index: number, settle: boolean) => {
    const next = Math.min(last, Math.max(0, index))
    if (next === current && !(settle && mixed)) return
    if (press.current) press.current.reported = true
    onChange(steps[next]!.value)
  }

  const fromPointer = (event: PointerEvent<HTMLDivElement>, settle = false) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const usable = rect.width - THUMB
    const ratio = usable > 0 ? (event.clientX - rect.left - THUMB / 2) / usable : 0
    moveTo(Math.round(ratio * last), settle)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return
    const target = {
      ArrowRight: current + 1,
      ArrowUp: current + 1,
      ArrowLeft: current - 1,
      ArrowDown: current - 1,
      Home: 0,
      End: last,
    }[event.key]
    if (target === undefined) return
    event.preventDefault()
    moveTo(target, true)
  }

  const Icon = thumb.icon
  return (
    <div
      role="slider"
      aria-label={label}
      aria-valuemin={steps[0]!.value}
      aria-valuemax={steps[last]!.value}
      aria-valuenow={steps[current]!.value}
      aria-valuetext={steps[current]!.name}
      aria-disabled={disabled || undefined}
      tabIndex={disabled ? -1 : 0}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        if (disabled) return
        const waiting = event.pointerType === 'touch'
        press.current = { startX: event.clientX, waiting, reported: false }
        event.currentTarget.setPointerCapture?.(event.pointerId)
        if (!waiting) fromPointer(event)
      }}
      onPointerMove={(event) => {
        if (!press.current || disabled) return
        if (Math.abs(event.clientX - press.current.startX) > TOUCH_SLOP) {
          press.current.waiting = false
        }
        if (!press.current.waiting) fromPointer(event)
      }}
      onPointerUp={(event) => {
        // A tap, or a press that ended where it started.
        if (press.current && !press.current.reported && !disabled) fromPointer(event, true)
        press.current = null
      }}
      onPointerCancel={() => {
        press.current = null
      }}
      className="relative h-11 w-full touch-pan-y rounded-pill select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <div
        aria-hidden
        className={cn('absolute inset-x-0 top-2 h-7 rounded-pill', trackClassName)}
        style={trackStyle}
      />
      {fill && (
        <div
          aria-hidden
          data-part="fill"
          className="absolute top-2 left-0 h-7 rounded-pill bg-(--tone)"
          style={toneStyle(fill.tone, {
            opacity: fill.opacity,
            width: `calc(${current * 25}% - ${current * 25 * 0.44}px + 22px)`,
          })}
        />
      )}
      {steps.map((step, index) => {
        if (index === current) return null
        const { className, opacity } = dot(index, current)
        return (
          <span
            key={step.value}
            aria-hidden
            data-part="dot"
            className={cn('absolute top-[19px] size-1.5 rounded-full', className)}
            style={{ left: `calc(${index * 25}% - ${index * 11}px + 19px)`, opacity }}
          />
        )
      })}
      <div
        aria-hidden
        data-part="thumb"
        className="absolute top-0 flex size-11 items-center justify-center rounded-full border-4 border-background bg-background"
        style={{ left: position(current) }}
      >
        <span
          className="absolute inset-0 rounded-full bg-(--tone)"
          style={toneStyle(thumb.tone, { opacity: thumb.opacity })}
        />
        <Icon size={20} className={cn('relative', thumb.iconClassName)} />
      </div>
    </div>
  )
}

function iconClass(off: boolean): string {
  return off ? 'text-foreground opacity-60' : 'text-on-accent'
}

export interface BrightnessSliderProps {
  value: number
  /** The lamps of the group differ in brightness; `value` is the highest. */
  mixed?: boolean
  /** `temp-{step}` in white mode, the clamped color in color mode. */
  tone: string
  /** The lamp is off: muted look, still editable. */
  off: boolean
  /** The lamp is offline: not interactive. */
  disabled: boolean
  onChange: (value: number) => void
}

export function BrightnessSlider({
  value,
  mixed,
  tone,
  off,
  disabled,
  onChange,
}: BrightnessSliderProps) {
  const opacity = off ? 0.3 : brightnessFillOpacity(value)
  const color = off ? 'var(--color-muted)' : tone
  return (
    <StepSlider
      label="Brilho"
      steps={BRIGHTNESS_STEPS}
      value={value}
      mixed={mixed}
      disabled={disabled}
      onChange={onChange}
      trackClassName="bg-border"
      fill={{ tone: color, opacity }}
      thumb={{
        tone: color,
        opacity: off ? 0.45 : Math.max(opacity, 0.7),
        icon: Lightbulb,
        iconClassName: iconClass(off),
      }}
      dot={(index, current) => ({
        className: index < current && !off ? 'bg-on-accent' : 'bg-muted',
        opacity: off ? 0.5 : 0.7,
      })}
    />
  )
}

export interface TemperatureSliderProps {
  value: number
  /** The lamps of the group differ in temperature; `value` is the highest. */
  mixed?: boolean
  off: boolean
  disabled: boolean
  onChange: (value: number) => void
  /** Gap between the slider and the end labels (14px mobile, 12px desktop). */
  labelsGapClassName?: string
}

export function TemperatureSlider({
  value,
  mixed,
  off,
  disabled,
  onChange,
  labelsGapClassName = 'gap-3',
}: TemperatureSliderProps) {
  const step = TEMPERATURE_STEPS[nearestStepIndex(TEMPERATURE_STEPS, value)]!.value
  return (
    <div className={cn('flex flex-col', labelsGapClassName)}>
      <StepSlider
        label="Temperatura"
        steps={TEMPERATURE_STEPS}
        value={value}
        mixed={mixed}
        disabled={disabled}
        onChange={onChange}
        trackStyle={{
          background:
            'linear-gradient(90deg, var(--color-temp-0), var(--color-temp-50) 50%, var(--color-temp-100))',
          opacity: off ? 0.22 : 1,
        }}
        thumb={{
          tone: off ? 'var(--color-muted)' : `var(--color-temp-${step})`,
          opacity: off ? 0.45 : 1,
          icon: Sun,
          iconClassName: iconClass(off),
        }}
        dot={() =>
          off
            ? { className: 'bg-muted', opacity: 0.5 }
            : { className: 'bg-on-accent', opacity: 0.45 }
        }
      />
      <div
        data-part="labels"
        className={cn(
          'flex justify-between text-caption leading-4 text-muted',
          off && 'opacity-50',
        )}
      >
        <span className="flex items-center gap-1.5">
          <Sun size={14} className="text-temp-warm" aria-hidden />
          Quente
        </span>
        <span className="flex items-center gap-1.5">
          Fria
          <Snowflake size={14} className="text-temp-cool" aria-hidden />
        </span>
      </div>
    </div>
  )
}
