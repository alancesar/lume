// Light commands (PRD 01 section 5, PRD 02 section 7): POST
// /api/lamps/{id}/command or /api/groups/{id}/command with optimistic update,
// rollback and an error toast.
//
// Each light (a group or a lamp without one) has an overlay of local edits (in
// flight + queued) shown over the server lamps. Precedence: overlay fields win over SSE until their command
// settles; the other fields follow SSE at once. On 200 the response is applied
// through the request ticket (so SSE patches received meanwhile win over it) and
// the sent fields leave the overlay. On error the whole overlay (queued edits
// included) is dropped, which shows the server truth again, then the toast shows.
//
// A group answers 200 when any lamp took the command: the ones that changed stay
// changed and a toast names the ones that did not answer.
//
// Debounce: trailing only, COMMAND_DEBOUNCE_MS after the last edit; a power
// change is sent at once. At most one command in flight per light; edits made
// meanwhile are coalesced and sent when it settles. Only the edited fields are
// sent, and `color`/`color_temp` never go together (ADR-09).
//
// The light's error toast (id = its key) is dismissed on its next edit and on
// any full 200 for it, so a stale "Tentar de novo" cannot resend over newer values.
// After unmount nothing runs, syncs or toasts.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { sendGroupCommand, sendLampCommand } from '@/api/client'
import { ConfigReportError, ConflictError, NetworkError, NotFoundError } from '@/api/errors'
import type { Lamp, LampCommand } from '@/api/types'
import { dismissToast, showErrorToast, type ToastAction } from '@/components/ui/toast'
import type { RequestTicket } from '@/home/useHomeState'
import { isEmptyCommand, mergeCommand } from '@/lamp/command'
import type { Light } from './light'

export const COMMAND_DEBOUNCE_MS = 250

const RETRY = 'Tentar de novo'
const ROLLED_BACK = 'Voltou ao ajuste anterior.'

interface Entry {
  /** As of the last edit. */
  light: Light
  queued: LampCommand
  inFlight: LampCommand | null
  timer: ReturnType<typeof setTimeout> | undefined
}

export interface LightCommands {
  /** Pending local edits per light key; apply them with `withLightOverlays`. */
  overlays: Readonly<Record<string, LampCommand>>
  edit: (light: Light, change: LampCommand) => void
}

interface Outcome {
  lamps: Lamp[]
  /** Lamps that were online and did not take the command, in the group's order. */
  unanswered: Lamp[]
}

async function sendCommand(light: Light, command: LampCommand): Promise<Outcome> {
  if (light.kind === 'lamp') {
    return { lamps: [await sendLampCommand(light.id, command)], unanswered: [] }
  }
  const { lamps, failed, skipped_offline } = await sendGroupCommand(light.id, command)
  // `skipped_offline` also has the lamps found offline by this very command.
  const unanswered = light.lamps.filter(
    ({ id, online }) => failed.includes(id) || (online && skipped_offline.includes(id)),
  )
  return { lamps, unanswered }
}

const names = new Intl.ListFormat('pt-BR', { type: 'conjunction' })

function showPartialFailure({ key, name }: Light, unanswered: Lamp[]) {
  if (unanswered.length === 1) {
    showErrorToast({
      id: key,
      title: `${unanswered[0]!.name} não respondeu`,
      message: `${name}: as outras lâmpadas mudaram.`,
    })
  } else {
    showErrorToast({
      id: key,
      title: `${unanswered.length} lâmpadas do grupo ${name} não responderam`,
      message: `${names.format(unanswered.map((lamp) => lamp.name))} continuam como estavam.`,
    })
  }
}

function showFailure(
  { kind, key: id, name }: Light,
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
      ...(kind === 'group'
        ? { message: ROLLED_BACK, action: retry }
        : { message: `${ROLLED_BACK} Tentando reconectar.` }),
    })
  } else if (error instanceof ConfigReportError || error instanceof NotFoundError) {
    if (error instanceof NotFoundError) refetch()
    showErrorToast({ id, title: 'Ajuste não aceito', message: `${name} continua como estava.` })
  } else {
    // 502, 503 and anything else. Some lamps of a group may have changed.
    if (kind === 'group') refetch()
    showErrorToast({ id, title: `${name} não respondeu`, message: ROLLED_BACK, action: retry })
  }
}

export function useLightCommand({
  beginRequest,
  refetch,
}: {
  beginRequest: () => RequestTicket
  refetch: () => void
}): LightCommands {
  const entries = useRef(new Map<string, Entry>())
  const disposed = useRef(false)
  const [overlays, setOverlays] = useState<Readonly<Record<string, LampCommand>>>({})

  const sync = useCallback((entry: Entry) => {
    const { key } = entry.light
    const overlay = mergeCommand(entry.inFlight ?? {}, entry.queued)
    setOverlays((current) => {
      const next = { ...current }
      if (isEmptyCommand(overlay)) delete next[key]
      else next[key] = overlay
      return next
    })
  }, [])

  const engine = useMemo(() => {
    function entryFor(light: Light): Entry {
      let entry = entries.current.get(light.key)
      if (!entry) {
        entry = { light, queued: {}, inFlight: null, timer: undefined }
        entries.current.set(light.key, entry)
      }
      entry.light = light
      return entry
    }

    function schedule(entry: Entry) {
      clearTimeout(entry.timer)
      entry.timer = setTimeout(() => {
        entry.timer = undefined
        void run(entry)
      }, COMMAND_DEBOUNCE_MS)
    }

    function runNow(entry: Entry) {
      clearTimeout(entry.timer)
      entry.timer = undefined
      void run(entry)
    }

    async function run(entry: Entry): Promise<void> {
      if (entry.inFlight || isEmptyCommand(entry.queued)) return
      const command = entry.queued
      entry.inFlight = command
      entry.queued = {}
      const { light } = entry
      const ticket = beginRequest()
      try {
        const { lamps, unanswered } = await sendCommand(light, command)
        entry.inFlight = null
        if (disposed.current) return
        ticket.replaceLamps(lamps)
        sync(entry)
        if (unanswered.length > 0) showPartialFailure(light, unanswered)
        else dismissToast(light.key)
      } catch (error) {
        entry.inFlight = null
        if (disposed.current) return
        // Roll back first (server truth), then tell.
        entry.queued = {}
        clearTimeout(entry.timer)
        entry.timer = undefined
        sync(entry)
        const retry: ToastAction = {
          label: RETRY,
          onClick: () => {
            if (disposed.current) return
            entry.queued = mergeCommand(command, entry.queued)
            sync(entry)
            runNow(entry)
          },
        }
        showFailure(entry.light, error, retry, refetch)
      } finally {
        ticket.done()
      }
      // Edits made while in flight whose debounce already ran go now.
      if (entry.timer === undefined) void run(entry)
    }

    function edit(light: Light, change: LampCommand) {
      if (isEmptyCommand(change) || disposed.current) return
      dismissToast(light.key)
      const entry = entryFor(light)
      entry.queued = mergeCommand(entry.queued, change)
      sync(entry)
      if (change.power !== undefined) runNow(entry)
      else schedule(entry)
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
