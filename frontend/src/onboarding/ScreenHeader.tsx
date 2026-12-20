// Step header (Paper component: ScreenHeader): a 40px round "Voltar", the title
// and an optional subtitle. Mobile pads 24px sides and 12px on top; from `lg`
// it sits inside the 520px column with no padding.

import { ChevronLeft } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface ScreenHeaderProps {
  title: string
  subtitle?: string
  /** Without it there is no "Voltar" (e.g. the import result). */
  onBack?: () => void
  /** At 40% and inert, e.g. while the import runs. */
  backDisabled?: boolean
}

export function ScreenHeader({ title, subtitle, onBack, backDisabled = false }: ScreenHeaderProps) {
  return (
    <header className="flex items-center gap-3 px-6 pt-3 lg:px-0 lg:pt-0">
      {onBack && (
        <button
          type="button"
          aria-label="Voltar"
          disabled={backDisabled}
          onClick={onBack}
          className={cn(
            'flex size-10 shrink-0 items-center justify-center rounded-lg bg-surface text-foreground',
            'focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40',
          )}
        >
          <ChevronLeft size={20} aria-hidden />
        </button>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <h1 className="text-title leading-[22px] font-semibold text-foreground">{title}</h1>
        {subtitle && <p className="text-caption leading-4 text-muted">{subtitle}</p>}
      </div>
    </header>
  )
}
