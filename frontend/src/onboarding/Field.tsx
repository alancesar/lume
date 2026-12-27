// A labelled form field (Paper component: TextField): label 13 medium, a 52px
// surface control with radius 14, then the error (danger) or the hint. The
// control comes from the caller with `fieldControl` classes and these ids.

import { clsx } from 'clsx'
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

/**
 * A key or secret. Browsers offer to save whatever is in a `type="password"`
 * input and ignore `autoComplete="off"` there, so it is a text input drawn as
 * dots: use with `fieldControl(..., { masked: true })`. A text input also needs
 * spelling and capitals turned off, so the value never reaches a spell checker.
 * The dots are visual only: a screen reader reads the value, unlike in a password input.
 */
export const SECRET_INPUT = {
  type: 'text',
  autoComplete: 'off',
  autoCorrect: 'off',
  autoCapitalize: 'none',
  spellCheck: false,
} as const

export interface ControlOptions {
  mono?: boolean
  /** Shows dots instead of the value (see `SECRET_INPUT`). */
  masked?: boolean
  /** No value yet (a select on its placeholder): muted at 70% like Paper. */
  empty?: boolean
}

// clsx, not cn, wherever a text size meets a text color: tailwind-merge takes
// the custom sizes (`text-body`, `text-caption`) for colors and drops one.
export function fieldControl(
  error?: string | null,
  { mono = false, masked = false, empty = false }: ControlOptions = {},
) {
  return clsx(
    'h-[52px] w-full min-w-0 rounded-[14px] border-[1.5px] bg-surface px-4 outline-none',
    'placeholder:text-muted placeholder:opacity-70 focus-visible:border-accent',
    error ? 'border-danger' : 'border-transparent',
    mono ? 'font-mono text-[14px]' : 'text-body',
    masked && '[-webkit-text-security:disc]',
    empty ? 'text-muted/70' : 'text-foreground',
  )
}

export function Field({ id, label, error, hint, disabled = false, children }: FieldProps) {
  return (
    <div className={cn('flex flex-col gap-2', disabled && 'opacity-50')}>
      <label
        htmlFor={id}
        className={clsx('text-caption font-medium', error ? 'text-danger' : 'text-muted')}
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
