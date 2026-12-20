// Desktop top bar (Paper: Desktop 1440): brand, the "Casa" / "Configuração"
// pills and the connection status: the summary while the stream is fine, an
// empty ring with "Reconectando…" while it is down (same signal as the Home banner).

import type { View } from '@/config/useViewNavigation'
import { cn } from '@/lib/utils'

export interface TopBarProps {
  active: View
  onNavigate: (view: View) => void
  /** The connection summary; null hides it (unless reconnecting). */
  status: string | null
  /** The stream is down (useConnectionStatus): ring and "Reconectando…" instead. */
  reconnecting?: boolean
  className?: string
}

/** The accent dot and "Smarthouse" (also the onboarding top bar). */
export function Brand({ className }: { className?: string }) {
  return (
    <div className={cn('flex items-center gap-2.5', className)}>
      <span aria-hidden className="size-3 rounded-full bg-accent" />
      <span className="text-title leading-[22px] font-bold tracking-[-0.01em] text-foreground">
        Smarthouse
      </span>
    </div>
  )
}

const PILLS: { view: View; label: string }[] = [
  { view: 'home', label: 'Casa' },
  { view: 'config', label: 'Configuração' },
]

export function TopBar({
  active,
  onNavigate,
  status,
  reconnecting = false,
  className,
}: TopBarProps) {
  return (
    <header className={cn('h-[72px] items-center border-b border-border px-12', className)}>
      <Brand className="w-60 shrink-0" />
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
      {reconnecting ? (
        <div className="flex shrink-0 items-center gap-2">
          <span
            aria-hidden
            className="size-2 rounded-full border-[1.5px] border-solid border-muted bg-transparent"
          />
          <span className="text-caption leading-4 text-muted">Reconectando…</span>
        </div>
      ) : (
        status !== null && (
          <div className="flex shrink-0 items-center gap-2">
            <span aria-hidden className="size-2 rounded-full bg-accent" />
            <span className="text-caption leading-4 text-muted">{status}</span>
          </div>
        )
      )}
    </header>
  )
}
