import { Power } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface PowerButtonProps {
  /** The room or lamp name, for the label ("Apagar Sala"). */
  name: string
  on: boolean
  disabled: boolean
  /** A command is in flight: clicks are ignored, with no visual change. */
  busy: boolean
  onToggle: () => void
}

export function PowerButton({ name, on, disabled, busy, onToggle }: PowerButtonProps) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-busy={busy}
      aria-label={`${on ? 'Apagar' : 'Acender'} ${name}`}
      disabled={disabled}
      onClick={busy ? undefined : onToggle}
      className={cn(
        'flex size-[52px] shrink-0 items-center justify-center rounded-full transition-colors',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        'disabled:opacity-40',
        on ? 'bg-accent text-on-accent' : 'bg-surface text-muted',
      )}
    >
      <Power size={22} strokeWidth={2.2} aria-hidden />
    </button>
  )
}
