// The Home header (date, "Casa", the mobile gear), shared by Home and its error
// screens; the children (summary line, banner) go under the title.

import type { ReactNode } from 'react'
import { formatHeaderDate } from '@/lib/date'
import { ConfigButton } from './ConfigButton'

export function HomeHeader({
  today,
  onOpenConfig,
  children,
}: {
  today: Date
  onOpenConfig: () => void
  children?: ReactNode
}) {
  return (
    <header className="relative flex flex-col gap-1.5 px-6 pt-6 pb-5 lg:pt-0">
      <ConfigButton onClick={onOpenConfig} className="absolute top-4 right-6 lg:hidden" />
      <p className="text-caption leading-4 font-medium tracking-[0.02em] text-muted">
        {formatHeaderDate(today)}
      </p>
      <h1 className="text-headline leading-9 font-bold tracking-[-0.02em] text-foreground">Casa</h1>
      {children}
    </header>
  )
}
