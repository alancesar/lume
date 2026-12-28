// A checkbox with its label and hint (Paper component: Checkbox): a 22px box in
// a row at least 44px tall, all of it clickable.

import { Check } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface CheckboxProps {
  id: string
  label: string
  hint: string
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
}

export function Checkbox({ id, label, hint, checked, onChange, disabled = false }: CheckboxProps) {
  return (
    <label className={cn('flex min-h-11 items-center gap-3', disabled && 'opacity-50')}>
      <span className="relative flex size-[22px] shrink-0">
        <input
          id={id}
          type="checkbox"
          // The hint is inside the <label> only to be clickable.
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-hint`}
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          className={cn(
            'size-full appearance-none rounded-sm border-[1.5px] border-muted',
            'checked:border-accent checked:bg-accent',
            'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
          )}
        />
        {checked && (
          <Check
            size={16}
            strokeWidth={3}
            className="pointer-events-none absolute inset-0 m-auto text-on-accent"
            aria-hidden
          />
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span id={`${id}-label`} className="text-body leading-5 font-medium text-foreground">
          {label}
        </span>
        <span id={`${id}-hint`} className="text-caption leading-[18px] text-muted">
          {hint}
        </span>
      </span>
    </label>
  )
}
