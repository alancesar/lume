import { LoaderCircle } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { Status } from './useConfigEditor'

const LABELS: Record<Status, string> = {
  synced: 'Sincronizado',
  changed: 'Alterado',
  syncing: 'Sincronizando…',
  invalid: 'YAML inválido',
  missing: 'Sem arquivo',
}

function Dot({ status }: { status: Status }) {
  if (status === 'syncing') {
    return <LoaderCircle size={14} className="shrink-0 animate-spin text-muted" aria-hidden />
  }
  return (
    <span
      aria-hidden
      className={cn(
        'size-2 shrink-0 rounded-full',
        status === 'synced' && 'bg-accent',
        status === 'invalid' && 'bg-danger',
        status === 'changed' && 'border-[1.5px] border-foreground',
        status === 'missing' && 'border-[1.5px] border-muted',
      )}
    />
  )
}

export function StatusPill({ status }: { status: Status }) {
  return (
    <span className="flex h-8 shrink-0 items-center gap-2 rounded-2xl bg-surface px-3 text-caption leading-4 font-medium text-foreground">
      <Dot status={status} />
      {LABELS[status]}
    </span>
  )
}
