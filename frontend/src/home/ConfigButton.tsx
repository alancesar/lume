// Mobile entry to the YAML editor (Paper: Mobile 390), top right of Home.

import { Settings } from 'lucide-react'
import { cn } from '@/lib/utils'

export function ConfigButton({ onClick, className }: { onClick: () => void; className?: string }) {
  return (
    <button
      type="button"
      aria-label="Configuração"
      onClick={onClick}
      className={cn(
        'flex size-11 items-center justify-center rounded-[22px] bg-surface text-foreground',
        'focus-visible:outline-2 focus-visible:outline-accent',
        className,
      )}
    >
      <Settings size={20} aria-hidden />
    </button>
  )
}
