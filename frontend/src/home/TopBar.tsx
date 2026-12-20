// Desktop top bar (Paper: Desktop 1440): brand, the "Casa" / "Configuração"
// pills and, while the stream is connected, the connection summary.

import type { View } from '@/config/useViewNavigation'
import { cn } from '@/lib/utils'

export interface TopBarProps {
  active: View
  onNavigate: (view: View) => void
  /** Shown while the SSE stream is open; null hides it. */
  status: string | null
  className?: string
}

const PILLS: { view: View; label: string }[] = [
  { view: 'home', label: 'Casa' },
  { view: 'config', label: 'Configuração' },
]

export function TopBar({ active, onNavigate, status, className }: TopBarProps) {
  return (
    <header className={cn('h-[72px] items-center border-b border-border px-12', className)}>
      <div className="flex w-60 shrink-0 items-center gap-2.5">
        <span aria-hidden className="size-3 rounded-full bg-accent" />
        <span className="text-title leading-[22px] font-bold tracking-[-0.01em] text-foreground">
          Smarthouse
        </span>
      </div>
      <nav aria-label="Principal" className="flex flex-1 items-center gap-2">
        {PILLS.map(({ view, label }) => {
          const current = view === active
          return (
            <button
              key={view}
              type="button"
              aria-current={current ? 'page' : undefined}
              onClick={() => {
                if (!current) onNavigate(view)
              }}
              className={cn(
                'flex h-10 items-center rounded-[20px] px-[18px] text-body leading-[18px]',
                'focus-visible:outline-2 focus-visible:outline-accent',
                current ? 'bg-surface font-semibold text-foreground' : 'font-medium text-muted',
              )}
            >
              {label}
            </button>
          )
        })}
      </nav>
      {status !== null && (
        <div className="flex shrink-0 items-center gap-2">
          <span aria-hidden className="size-2 rounded-full bg-accent" />
          <span className="text-caption leading-4 text-muted">{status}</span>
        </div>
      )}
    </header>
  )
}
