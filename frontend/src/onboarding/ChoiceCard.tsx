// A welcome choice (Paper component: Choice card): icon disc, optional badge,
// title and description; the whole card is the button.

import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface ChoiceCardProps {
  icon: LucideIcon
  /** Icon color class, e.g. `text-accent`. */
  iconTone: string
  badge?: string
  title: string
  description: string
  onClick: () => void
}

export function ChoiceCard({
  icon: Icon,
  iconTone,
  badge,
  title,
  description,
  onClick,
}: ChoiceCardProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-start gap-4 rounded-lg bg-surface p-5 text-left',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
      )}
    >
      <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-background">
        <Icon size={22} strokeWidth={2} className={iconTone} aria-hidden />
      </span>
      <span className="flex flex-1 flex-col gap-1">
        {badge && (
          <span className="text-caption leading-4 font-medium text-accent-text">{badge}</span>
        )}
        <span className="text-title leading-[22px] font-semibold text-foreground">{title}</span>
        <span className="text-body leading-[21px] text-muted">{description}</span>
      </span>
    </button>
  )
}
