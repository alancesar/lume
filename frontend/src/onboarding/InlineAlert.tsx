// An alert inside a form or a result (Paper component: InlineAlert): CircleAlert
// 18px, title and message on a 14% tint. `danger`: the action failed (the
// IssueBox tint); `notice`: it worked or will, with a caveat (accent tint).

import { CircleAlert } from 'lucide-react'
import { cn } from '@/lib/utils'

export type AlertTone = 'danger' | 'notice'

export interface InlineAlertProps {
  title: string
  message: string
  tone?: AlertTone
}

const TINT: Record<AlertTone, string> = {
  danger: 'bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)]',
  notice: 'bg-[color-mix(in_srgb,var(--color-accent)_14%,transparent)]',
}

export function InlineAlert({ title, message, tone = 'danger' }: InlineAlertProps) {
  return (
    <div
      role="alert"
      className={cn('flex items-start gap-3 rounded-[14px] px-3.5 py-3', TINT[tone])}
    >
      <span className="flex h-5 w-[18px] shrink-0 items-center justify-center">
        <CircleAlert
          size={18}
          className={tone === 'danger' ? 'text-danger' : 'text-accent-text'}
          aria-hidden
        />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-body leading-5 font-semibold text-foreground">{title}</p>
        <p className="text-caption leading-[18px] text-foreground/85">{message}</p>
      </div>
    </div>
  )
}
