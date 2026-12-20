// Lamp commands (PRD 01 section 5): POST /api/lamps/{id}/command with optimistic
// update, rollback and an error toast.
//
// Each lamp has an overlay of local edits (in flight + queued) shown over the
// server lamp. Precedence: overlay fields win over SSE until their command
// settles; the other fields follow SSE at once. On 200 the response is applied
// through the request ticket (so SSE patches received meanwhile win over it) and
// the sent fields leave the overlay. On error the whole overlay (queued edits
// included) is dropped, which shows the server truth again, then the toast shows.
//
// Debounce: trailing only, COMMAND_DEBOUNCE_MS after the last edit; a power
// change is sent at once. At most one command in flight per lamp; edits made
// meanwhile are coalesced and sent when it settles. Only the edited fields are
// sent, and `color`/`color_temp` never go together (ADR-09).
//
// The lamp's error toast (id = lamp id) is dismissed on its next edit and on
// any 200 for it, so a stale "Tentar de novo" cannot resend over newer values.
// After unmount nothing runs, syncs or toasts.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { sendLampCommand } from '@/api/client'
import { ConfigReportError, ConflictError, NetworkError, NotFoundError } from '@/api/errors'
import type { Lamp, LampCommand } from '@/api/types'
import { dismissToast, showErrorToast, type ToastAction } from '@/components/ui/toast'
import type { RequestTicket } from '@/home/useHomeState'
import { isEmptyCommand, mergeCommand } from './command'

export const COMMAND_DEBOUNCE_MS = 250

const RETRY = 'Tentar de novo'
const ROLLED_BACK = 'Voltou ao ajuste anterior.'

interface Entry {
  name: string
  queued: LampCommand
  inFlight: LampCommand | null
  timer: ReturnType<typeof setTimeout> | undefined
}

export interface LampCommands {
  /** Pending local edits per lamp id; apply them with `applyOverlay`. */
  overlays: Readonly<Record<string, LampCommand>>
  edit: (lamp: Lamp, change: LampCommand) => void
}

function showFailure(
  name: string,
  id: string,
  error: unknown,
  retry: ToastAction,
  refetch: () => void,
) {
  if (error instanceof NetworkError) {
    showErrorToast({
      id,
      title: 'Sem conexão com o Smarthouse',
      message: ROLLED_BACK,
      action: retry,
    })
  } else if (error instanceof ConflictError) {
    refetch()
    showErrorToast({
      id,
      title: `${name} ficou offline`,
      message: `${ROLLED_BACK} Tentando reconectar.`,
    })
  } else if (error instanceof ConfigReportError || error instanceof NotFoundError) {
    if (error instanceof NotFoundError) refetch()
    showErrorToast({ id, title: 'Ajuste não aceito', message: `${name} continua como estava.` })
  } else {
    // 502, 503 and anything else.
    showErrorToast({ id, title: `${name} não respondeu`, message: ROLLED_BACK, action: retry })
  }
}

export function useLampCommand({
  beginRequest,
  refetch,
}: {
  beginRequest: () => RequestTicket
  refetch: () => void
}): LampCommands {
  const entries = useRef(new Map<string, Entry>())
  const disposed = useRef(false)
  const [overlays, setOverlays] = useState<Readonly<Record<string, LampCommand>>>({})

  const sync = useCallback((id: string, entry: Entry) => {
    const overlay = mergeCommand(entry.inFlight ?? {}, entry.queued)
    setOverlays((current) => {
      const next = { ...current }
      if (isEmptyCommand(overlay)) delete next[id]
      else next[id] = overlay
      return next
    })
  }, [])

  const engine = useMemo(() => {
    function entryFor(lamp: Lamp): Entry {
      let entry = entries.current.get(lamp.id)
      if (!entry) {
        entry = { name: lamp.name, queued: {}, inFlight: null, timer: undefined }
        entries.current.set(lamp.id, entry)
      }
      entry.name = lamp.name
      return entry
    }

    function schedule(id: string, entry: Entry) {
      clearTimeout(entry.timer)
      entry.timer = setTimeout(() => {
        entry.timer = undefined
        void run(id, entry)
      }, COMMAND_DEBOUNCE_MS)
    }

    function runNow(id: string, entry: Entry) {
      clearTimeout(entry.timer)
      entry.timer = undefined
      void run(id, entry)
    }

    async function run(id: string, entry: Entry): Promise<void> {
      if (entry.inFlight || isEmptyCommand(entry.queued)) return
      const command = entry.queued
      entry.inFlight = command
      entry.queued = {}
      const ticket = beginRequest()
      try {
        const lamp = await sendLampCommand(id, command)
        entry.inFlight = null
        if (disposed.current) return
        ticket.replaceLamp(lamp)
        sync(id, entry)
        dismissToast(id)
      } catch (error) {
        entry.inFlight = null
        if (disposed.current) return
        // Roll back first (server truth), then tell.
        entry.queued = {}
        clearTimeout(entry.timer)
        entry.timer = undefined
        sync(id, entry)
        const retry: ToastAction = {
          label: RETRY,
          onClick: () => {
            if (disposed.current) return
            entry.queued = mergeCommand(command, entry.queued)
            sync(id, entry)
            runNow(id, entry)
          },
        }
        showFailure(entry.name, id, error, retry, refetch)
      } finally {
        ticket.done()
      }
      // Edits made while in flight whose debounce already ran go now.
      if (entry.timer === undefined) void run(id, entry)
    }

    function edit(lamp: Lamp, change: LampCommand) {
      if (isEmptyCommand(change) || disposed.current) return
      dismissToast(lamp.id)
      const entry = entryFor(lamp)
      entry.queued = mergeCommand(entry.queued, change)
      sync(lamp.id, entry)
      if (change.power !== undefined) runNow(lamp.id, entry)
      else schedule(lamp.id, entry)
    }

    return { edit }
  }, [beginRequest, refetch, sync])

  useEffect(() => {
    const map = entries.current
    disposed.current = false // StrictMode mounts twice
    return () => {
      disposed.current = true
      map.forEach((entry) => clearTimeout(entry.timer))
    }
  }, [])

  return { overlays, edit: engine.edit }
}
