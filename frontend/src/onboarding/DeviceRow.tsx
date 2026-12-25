// One lamp or device of a result list (Paper: Lista, Já cadastradas): the name,
// a detail line and a mark in a 24px slot.

import { clsx } from 'clsx'
import { Check } from 'lucide-react'
import type { ReactNode } from 'react'

// Plain strings or clsx, never cn, where a text size meets a text color.
const NAME = 'text-body leading-[18px] font-medium text-foreground'
const MONO_ID = 'font-mono text-[12px] leading-4 text-muted'
const ROW = 'flex items-center gap-3 border-t border-border'

export interface DeviceRowProps {
  name: string
  detail: string
  mono: boolean
  tall: boolean
  mark: ReactNode
}

export function DeviceRow({ name, detail, mono, tall, mark }: DeviceRowProps) {
  return (
    <li className={clsx(ROW, tall ? 'h-16 shrink-0' : 'min-h-[60px] py-2.5')}>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className={NAME}>{name}</p>
        <p className={mono ? MONO_ID : 'text-caption leading-[18px] text-muted'}>{detail}</p>
      </div>
      <span className="flex size-6 shrink-0 items-center justify-center">{mark}</span>
    </li>
  )
}

/** The mark of a lamp this action stored or changed. */
export function SavedMark() {
  return (
    <span className="flex size-6 items-center justify-center rounded-[12px] bg-accent">
      <Check size={14} strokeWidth={3} className="text-on-accent" aria-hidden />
    </span>
  )
}
