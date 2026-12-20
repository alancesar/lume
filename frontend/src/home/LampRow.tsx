import type { Lamp } from '@/api/types'
import { lampStatusLabel } from '@/lib/steps'
import { cn } from '@/lib/utils'

export interface LampRowProps {
  lamp: Lamp
  selected: boolean
  /** Offline lamps are selectable too (their control screen explains it). */
  onSelect: (id: string) => void
}

export function LampRow({ lamp, selected, onSelect }: LampRowProps) {
  const on = lamp.online && lamp.power
  const offline = !lamp.online
  const status = lampStatusLabel(lamp)
  return (
    <button
      type="button"
      aria-label={`${lamp.name}, ${status}`}
      aria-current={selected || undefined}
      onClick={() => onSelect(lamp.id)}
      className="relative flex h-[60px] w-full items-center gap-3 border-t border-border text-left focus-visible:outline-2 focus-visible:outline-accent"
    >
      {/* Desktop selection: a pill behind the row; nothing shifts. */}
      {selected && (
        <span aria-hidden className="absolute inset-y-1 -right-3 -left-3 rounded-lg bg-surface" />
      )}
      <span
        aria-hidden
        className={cn(
          'relative size-2.5 shrink-0 rounded-full',
          on ? 'bg-accent' : 'border-[1.5px] border-muted',
          offline && 'border-dashed opacity-55',
        )}
      />
      <span
        className={cn(
          'relative min-w-0 flex-1 truncate text-body leading-[18px] font-medium',
          on || selected ? 'text-foreground' : 'text-muted',
          selected && 'font-semibold',
          offline && 'opacity-55',
        )}
      >
        {lamp.name}
      </span>
      <span className="relative w-20 shrink-0 text-right text-caption leading-4 text-muted">
        {status}
      </span>
    </button>
  )
}
