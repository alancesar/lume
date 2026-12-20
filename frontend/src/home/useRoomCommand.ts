// The room button command (PRD 01 section 5): POST /api/rooms/{id}/command
// with the power the client decided, then the failure toasts. No optimistic
// flip: the 200 body carries the room after the command, and SSE does the rest.

import { useCallback, useRef, useState } from 'react'
import { sendRoomCommand } from '@/api/client'
import { ConflictError, NetworkError } from '@/api/errors'
import type { Room, RoomCommandResult } from '@/api/types'
import { showErrorToast } from '@/components/ui/toast'
import type { RequestTicket } from './useHomeState'

const RETRY = 'Tentar de novo'

function failedTitle(result: RoomCommandResult, power: boolean): string {
  const { failed } = result
  if (failed.length === 1) {
    const name = result.room.lamps.find((lamp) => lamp.id === failed[0])?.name ?? failed[0]
    return `${name} ${power ? 'não acendeu' : 'não apagou'}`
  }
  return `${failed.length} lâmpadas ${power ? 'não acenderam' : 'não apagaram'}`
}

export interface RoomCommand {
  /** Ignored while a command for the same room is in flight. */
  send: (room: Room, power: boolean) => void
  pending: ReadonlySet<string>
}

export function useRoomCommand({
  beginRequest,
  refetch,
}: {
  beginRequest: () => RequestTicket
  refetch: () => void
}): RoomCommand {
  const inFlight = useRef(new Set<string>())
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set())

  const send = useCallback(
    (room: Room, power: boolean) => {
      // Returns false when ignored, so the toast stays open (a command is in flight).
      const retry = { label: RETRY, onClick: () => run() }

      function run(): boolean {
        if (inFlight.current.has(room.id)) return false
        inFlight.current.add(room.id)
        setPending(new Set(inFlight.current))
        void execute(beginRequest())
        return true
      }

      async function execute(ticket: RequestTicket): Promise<void> {
        try {
          const result = await sendRoomCommand(room.id, power)
          ticket.replaceRoom(result.room)
          if (result.failed.length > 0) {
            showErrorToast({
              title: failedTitle(result, power),
              message: `${room.name}: as outras lâmpadas responderam.`,
              action: retry,
            })
          }
        } catch (error) {
          // 502, 409 and the rest may have changed lamps (e.g. marked offline).
          refetch()
          if (error instanceof ConflictError) {
            // "room has no lamps": the client state was stale; the refetch fixes it.
            if (error.detail !== 'room has no lamps') {
              showErrorToast({ title: `${room.name} está offline` })
            }
          } else {
            // Timeouts and 5xx: the backend got it (or may have); network: it never did.
            showErrorToast({
              title:
                error instanceof NetworkError
                  ? 'Sem conexão com o Smarthouse'
                  : `${room.name} não respondeu`,
              message: 'Nenhuma lâmpada mudou de estado.',
              action: retry,
            })
          }
        } finally {
          ticket.done()
          inFlight.current.delete(room.id)
          setPending(new Set(inFlight.current))
        }
      }

      run()
    },
    [beginRequest, refetch],
  )

  return { send, pending }
}
