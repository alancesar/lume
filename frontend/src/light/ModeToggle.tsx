import type { Mode } from '@/api/types'
import { cn } from '@/lib/utils'

const OPTIONS: { mode: Mode; label: string }[] = [
  { mode: 'white', label: 'Branco' },
  { mode: 'color', label: 'Cor' },
]

export interface ModeToggleProps {
  mode: Mode
  disabled: boolean
  onChange: (mode: Mode) => void
}

/** Branco | Cor, on a surface (Paper: ModeToggle). */
export function ModeToggle({ mode, disabled, onChange }: ModeToggleProps) {
  return (
    <div role="group" aria-label="Modo" className="flex h-12 rounded-pill bg-background p-1">
      {OPTIONS.map((option) => {
        const selected = option.mode === mode
        return (
          <button
            key={option.mode}
            type="button"
            aria-pressed={selected}
            disabled={disabled}
            onClick={() => {
              if (!selected) onChange(option.mode)
            }}
            className={cn(
              'flex-1 rounded-pill leading-[18px] transition-colors',
              'focus-visible:outline-2 focus-visible:outline-accent',
              selected ? 'bg-foreground font-semibold text-background' : 'font-medium text-muted',
            )}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
