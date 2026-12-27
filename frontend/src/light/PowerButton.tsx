import { Power } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface PowerButtonProps {
  /** The light's name, for the label ("Apagar Teto"). */
  name: string
  on: boolean
  disabled: boolean
  onToggle: () => void
}

export function PowerButton({ name, on, disabled, onToggle }: PowerButtonProps) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={`${on ? 'Apagar' : 'Acender'} ${name}`}
      disabled={disabled}
      onClick={onToggle}
      className={cn(
        'flex size-11 shrink-0 items-center justify-center rounded-full transition-colors',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        'disabled:opacity-40',
        on ? 'bg-accent text-on-accent' : 'bg-background text-muted',
      )}
    >
      <Power size={18.5} strokeWidth={2.2} aria-hidden />
    </button>
  )
}
