// Known devices that no lamp uses (ids only for now; names are #65), each with
// a copyable YAML snippet to paste under `lamps:` of a room, and the way to
// import again from the Tuya Cloud, which brings new lamps to this list.

import { Check, CircleCheck, Copy } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { showErrorToast } from '@/components/ui/toast'
import { SECONDARY_BUTTON } from '@/lib/buttons'
import { cn } from '@/lib/utils'
import { snippetFor, unassignedCount } from './config'

export const COPIED_MS = 2000

export interface UnassignedPanelProps {
  /** null while loading (skeleton). */
  devices: string[] | null
  variant: 'mobile' | 'desktop'
  onImport: () => void
}

export function UnassignedPanel({ devices, variant, onImport }: UnassignedPanelProps) {
  const titleId = useId()
  const [copied, setCopied] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const copy = async (device: string) => {
    try {
      if (!navigator.clipboard) throw new Error('clipboard unavailable')
      await navigator.clipboard.writeText(snippetFor(device))
    } catch {
      showErrorToast({
        id: 'config-copy',
        title: 'Não foi possível copiar o trecho',
        message: 'Selecione e copie o texto manualmente.',
      })
      return
    }
    clearTimeout(timer.current)
    setCopied(device)
    timer.current = setTimeout(() => setCopied(null), COPIED_MS)
  }

  const row = variant === 'desktop' ? 'h-[68px]' : 'h-16'

  return (
    <section aria-labelledby={titleId} aria-busy={devices === null} className="flex flex-col">
      <div
        className={cn(
          'flex items-baseline justify-between',
          variant === 'desktop' ? 'pb-2' : 'pb-1.5',
        )}
      >
        <h2 id={titleId} className="text-title leading-[22px] font-semibold text-foreground">
          Não atribuídas
        </h2>
        {devices !== null && (
          <span className="text-caption leading-4 text-muted">
            {unassignedCount(devices.length)}
          </span>
        )}
      </div>
      {devices === null ? (
        [0, 1].map((i) => (
          <div key={i} aria-hidden className={cn('flex items-center border-t border-border', row)}>
            <span className="h-2.5 w-40 rounded-full bg-border" />
          </div>
        ))
      ) : (
        <>
          {devices.length === 0 && (
            <div className={cn('flex items-center gap-3 border-t border-border', row)}>
              <CircleCheck size={18} className="shrink-0 text-muted" aria-hidden />
              <span className="text-body leading-5 text-muted">
                Todas as lâmpadas estão em um cômodo.
              </span>
            </div>
          )}
          <ul>
            {devices.map((device) => {
              const done = copied === device
              return (
                <li
                  key={device}
                  className={cn(
                    'flex items-center justify-between gap-3 border-t border-border',
                    row,
                  )}
                >
                  <span className="min-w-0 truncate font-mono text-caption leading-4 font-medium text-foreground">
                    {device}
                  </span>
                  <button
                    type="button"
                    aria-label={`Copiar trecho de ${device}`}
                    onClick={() => void copy(device)}
                    className={cn(
                      'flex h-9 w-[133px] shrink-0 items-center justify-center gap-1.5 rounded-[18px] bg-surface text-caption leading-4 font-medium',
                      'focus-visible:outline-2 focus-visible:outline-accent',
                      done ? 'text-accent-text' : 'text-foreground',
                    )}
                  >
                    {done ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
                    <span>{done ? 'Copiado' : 'Copiar trecho'}</span>
                  </button>
                </li>
              )
            })}
          </ul>
          {devices.length > 0 && (
            <p className="border-t border-border pt-3 text-caption leading-[18px] text-muted">
              Copie o trecho, cole em lamps: de um cômodo e dê um nome à lâmpada.
            </p>
          )}
        </>
      )}
      <div className="pt-5">
        <button type="button" onClick={onImport} className={SECONDARY_BUTTON}>
          Importar da Tuya Cloud
        </button>
      </div>
    </section>
  )
}
