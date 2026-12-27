// HSV color wheel, hand-built (no dependency, owner decision). 248px disc: hue
// 0 at 3 o'clock growing clockwise, saturation 0 at the center to 100 at the
// edge, value fixed at 100%. The thumb and the preview dot show the real color.
// The hue literals below are the color space itself, not theme colors.

import { useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import type { Color } from '@/api/types'
import { WHEEL_RADIUS, colorToPoint, pointToColor, realColor } from '@/lib/color'
import { cn } from '@/lib/utils'
import { toneStyle } from './sliders'

const THUMB = 36
const STEP = 5

const WHEEL_BACKGROUND = [
  'radial-gradient(closest-side, #FFFFFF, #FFFFFF00)',
  'conic-gradient(from 90deg, #FF0000, #FFFF00 16.667%, #00FF00 33.333%, #00FFFF 50%, #0000FF 66.667%, #FF00FF 83.333%, #FF0000)',
].join(', ')

export interface ColorWheelProps {
  color: Color
  /** The lamps of the group differ, so picking `color` again is reported too. */
  mixed?: boolean
  /** The light is off: dimmed, still editable. */
  off?: boolean
  disabled: boolean
  onChange: (color: Color) => void
  /** Shown after the value (the mixed-colors hint). */
  hint?: ReactNode
}

export function ColorWheel({
  color,
  mixed = false,
  off = false,
  disabled,
  onChange,
  hint,
}: ColorWheelProps) {
  const dragging = useRef(false)
  const tone = realColor(color)
  const point = colorToPoint(color)
  const text = `Matiz ${color.h}° · Saturação ${color.s}%`

  const report = (next: Color) => {
    if (mixed || next.h !== color.h || next.s !== color.s) onChange(next)
  }

  const fromPointer = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const scale = rect.width > 0 ? (2 * WHEEL_RADIUS) / rect.width : 1
    report(pointToColor((event.clientX - rect.left) * scale, (event.clientY - rect.top) * scale))
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return
    const { h, s } = color
    const next = {
      ArrowRight: { h: (h + STEP) % 360, s },
      ArrowLeft: { h: (h - STEP + 360) % 360, s },
      ArrowUp: { h, s: Math.min(100, s + STEP) },
      ArrowDown: { h, s: Math.max(0, s - STEP) },
    }[event.key]
    if (!next) return
    event.preventDefault()
    report(next)
  }

  return (
    <div className="flex flex-col items-center gap-4">
      <div
        role="slider"
        aria-label="Cor"
        aria-valuemin={0}
        aria-valuemax={359}
        aria-valuenow={color.h}
        aria-valuetext={text}
        aria-disabled={disabled || undefined}
        tabIndex={disabled ? -1 : 0}
        onKeyDown={onKeyDown}
        onPointerDown={(event) => {
          if (disabled) return
          dragging.current = true
          event.currentTarget.setPointerCapture?.(event.pointerId)
          fromPointer(event)
        }}
        onPointerMove={(event) => {
          if (dragging.current && !disabled) fromPointer(event)
        }}
        onPointerUp={() => {
          dragging.current = false
        }}
        onPointerCancel={() => {
          dragging.current = false
        }}
        className={cn(
          'relative size-[248px] shrink-0 touch-none rounded-full select-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent',
          (off || disabled) && 'opacity-40',
        )}
        style={{ background: WHEEL_BACKGROUND }}
      >
        <span
          aria-hidden
          data-part="thumb"
          className="absolute size-9 rounded-full border-4 border-[#FFFFFF] bg-(--tone)"
          style={toneStyle(tone, {
            left: `${point.x - THUMB / 2}px`,
            top: `${point.y - THUMB / 2}px`,
          })}
        />
      </div>
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden
          data-part="preview"
          className="size-3.5 rounded-full bg-(--tone)"
          style={toneStyle(tone)}
        />
        <span className={cn('leading-[18px] font-medium', off ? 'text-muted' : 'text-foreground')}>
          {text}
        </span>
        {hint}
      </div>
    </div>
  )
}
