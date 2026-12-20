// Home banner while the SSE stream is down (Paper: Home / Reconectando). Shown
// from useConnectionStatus, so it waits 2 s and never flickers on short blips.

import { CircleCheck, LoaderCircle } from 'lucide-react'
import type { ConnectionStatus } from './useConnectionStatus'

export function ConnectionBanner({ status }: { status: ConnectionStatus }) {
  if (status === 'idle') return null
  const reconnecting = status === 'reconnecting'
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex w-full items-center gap-3 rounded-md bg-surface px-4 py-3"
    >
      <span className="flex size-5 shrink-0 items-center justify-center">
        {reconnecting ? (
          <LoaderCircle
            size={20}
            strokeWidth={2}
            className="animate-spin text-muted motion-reduce:animate-none"
            aria-hidden
          />
        ) : (
          <CircleCheck size={20} strokeWidth={2} className="text-accent" aria-hidden />
        )}
      </span>
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="text-body leading-5 font-medium text-foreground">
          {reconnecting ? 'Reconectando…' : 'Conectado de novo'}
        </p>
        {reconnecting && (
          <p className="text-caption leading-[18px] text-muted">
            Os estados podem estar desatualizados.
          </p>
        )}
      </div>
    </div>
  )
}
