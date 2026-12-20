// A labelled form field (Paper component: TextField): label 13 medium, a 52px
// surface control with radius 14, then the error (danger) or the hint. The
// control comes from the caller with `fieldControl` classes and these ids.

import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export interface FieldProps {
  id: string
  label: string
  error?: string | null
  hint?: string
  disabled?: boolean
  children: ReactNode
}

/** Props the control needs to link its label, error and hint. */
export function fieldAria(id: string, error?: string | null, hint?: string) {
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined
  return {
    id,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': describedBy,
  } as const
}

export function fieldControl(error?: string | null, mono = false) {
  return cn(
    'h-[52px] w-full min-w-0 rounded-[14px] border-[1.5px] bg-surface px-4 text-foreground outline-none',
    'placeholder:text-muted placeholder:opacity-70 focus-visible:border-accent',
    error ? 'border-danger' : 'border-transparent',
    mono ? 'font-mono text-[14px]' : 'text-body',
  )
}

export function Field({ id, label, error, hint, disabled = false, children }: FieldProps) {
  return (
    <div className={cn('flex flex-col gap-2', disabled && 'opacity-50')}>
      <label
        htmlFor={id}
        className={cn('text-caption font-medium', error ? 'text-danger' : 'text-muted')}
      >
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="text-caption leading-[18px] text-danger">
          {error}
        </p>
      ) : (
        hint && (
          <p id={`${id}-hint`} className="text-caption leading-[18px] text-muted">
            {hint}
          </p>
        )
      )}
    </div>
  )
}
