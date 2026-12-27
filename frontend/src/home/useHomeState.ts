// The Home data: GET /api/state, live-patched by the SSE stream (ADR-03).
// Every (re)connect, config.reloaded and resync refetch the whole state.
//
// A response (GET /api/state, the room of a room-command 200 or the lamps of a
// lamp- or group-command 200) can be older
// than SSE patches that arrived while it was in flight: e.g. after a 502 the
// backend resyncs the failed lamps and emits lamp.updated before the GET
// answers. So patches received while any request is in flight are kept and
// replayed over its response.
//
// A 404 (no config) or 422 (invalid config) drops the rooms: they are no longer
// real. A network/5xx/timeout failure keeps the rooms already shown.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { getState } from '@/api/client'
import { ApiError, ConfigReportError, NotFoundError } from '@/api/errors'
import type { Lamp, LampOnlineEvent, Room } from '@/api/types'
import { useEventStream } from '@/api/useEventStream'

/** A request in flight; its response is applied with the patches it missed. */
export interface RequestTicket {
  /** Apply the room returned by the request (room-command 200). */
  replaceRoom: (room: Room) => void
  /** Apply the lamps returned by the request (lamp- or group-command 200). */
  replaceLamps: (lamps: Lamp[]) => void
  /** Call once the request settled, whatever the outcome. */
  done: () => void
}

export interface HomeState {
  /** null until the first GET /api/state answers. */
  rooms: Room[] | null
  /** The last load error; the rooms are kept unless it is a 404 or 422. */
  error: ApiError | null
  /** The SSE stream is open. */
  connected: boolean
  /** The SSE stream opened at least once. */
  opened: boolean
  /** GET /api/state; resolves once this request settled, whatever the outcome. */
  refetch: () => Promise<void>
  /** A GET /api/state is in flight (any caller: stream, retry, auto-retry). */
  refetching: boolean
  /** The same, read now (for timers and click guards). */
  isRefetching: () => boolean
  /** Counts config.reloaded events, so the YAML editor (on the same stream) can react. */
  configReloads: number
  beginRequest: () => RequestTicket
}

type Patch = (rooms: Room[]) => Room[]

function mapLamps(rooms: Room[], id: string, update: (lamp: Lamp) => Lamp): Room[] {
  return rooms.map((room) =>
    room.lamps.some((lamp) => lamp.id === id)
      ? { ...room, lamps: room.lamps.map((lamp) => (lamp.id === id ? update(lamp) : lamp)) }
      : room,
  )
}

/** Patches received while requests are in flight, replayed over their responses. */
function usePatchLog() {
  const seq = useRef(0)
  const log = useRef<{ seq: number; patch: Patch }[]>([])
  const active = useRef<number[]>([])

  const begin = useCallback((): number => {
    active.current.push(seq.current)
    return seq.current
  }, [])

  const end = useCallback((mark: number) => {
    const index = active.current.indexOf(mark)
    if (index >= 0) active.current.splice(index, 1)
    const oldest = Math.min(...active.current)
    log.current = log.current.filter((entry) => entry.seq > oldest)
  }, [])

  const record = useCallback((patch: Patch) => {
    if (active.current.length === 0) return
    log.current.push({ seq: ++seq.current, patch })
  }, [])

  const replay = useCallback(
    (rooms: Room[], mark: number): Room[] =>
      log.current.filter((entry) => entry.seq > mark).reduce((acc, e) => e.patch(acc), rooms),
    [],
  )

  return useMemo(() => ({ begin, end, record, replay }), [begin, end, record, replay])
}

export function useHomeState(): HomeState {
  const [rooms, setRooms] = useState<Room[] | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [configReloads, setConfigReloads] = useState(0)
  const latest = useRef(0)
  const inFlight = useRef(0)
  const inFlightListeners = useRef(new Set<() => void>())
  const patches = usePatchLog()

  const track = useCallback((delta: number) => {
    inFlight.current += delta
    inFlightListeners.current.forEach((listener) => listener())
  }, [])
  const subscribeInFlight = useCallback((listener: () => void) => {
    const listeners = inFlightListeners.current
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }, [])
  const isRefetching = useCallback(() => inFlight.current > 0, [])
  const refetching = useSyncExternalStore(subscribeInFlight, isRefetching)

  const refetch = useCallback((): Promise<void> => {
    const request = ++latest.current
    const mark = patches.begin()
    track(1)
    return getState().then(
      (state) => {
        track(-1)
        if (request === latest.current) {
          setRooms(patches.replay(state.rooms, mark))
          setError(null)
        }
        patches.end(mark)
      },
      (cause: unknown) => {
        track(-1)
        if (request === latest.current) {
          const error = cause instanceof ApiError ? cause : new ApiError(String(cause), null)
          setError(error)
          if (error instanceof NotFoundError || error instanceof ConfigReportError) setRooms(null)
        }
        patches.end(mark)
      },
    )
  }, [patches, track])

  // The stream also refetches on open; this covers a stream that never opens.
  useEffect(() => {
    void refetch()
  }, [refetch])

  const beginRequest = useCallback((): RequestTicket => {
    const mark = patches.begin()
    let settled = false
    return {
      replaceRoom: (room: Room) => {
        const [patched] = patches.replay([room], mark)
        if (!patched) return
        setRooms((current) => current && current.map((r) => (r.id === patched.id ? patched : r)))
      },
      replaceLamps: (lamps: Lamp[]) => {
        // A stand-in room, so only the patches for these lamps are replayed.
        const [patched] = patches.replay(
          [{ id: '', name: '', icon: null, lamps, groups: [] }],
          mark,
        )
        const next = patched?.lamps ?? []
        setRooms(
          (current) =>
            current && next.reduce((acc, lamp) => mapLamps(acc, lamp.id, () => lamp), current),
        )
      },
      done: () => {
        if (settled) return
        settled = true
        patches.end(mark)
      },
    }
  }, [patches])

  const applyPatch = (patch: Patch) => {
    patches.record(patch)
    setRooms((current) => current && patch(current))
  }

  const { connected, opened } = useEventStream({
    onRefetch: () => void refetch(),
    onLampUpdated: (lamp: Lamp) => applyPatch((rs) => mapLamps(rs, lamp.id, () => lamp)),
    onLampOnline: ({ id, online }: LampOnlineEvent) =>
      applyPatch((rs) => mapLamps(rs, id, (lamp) => ({ ...lamp, online }))),
    onConfigReloaded: () => setConfigReloads((n) => n + 1),
  })

  return {
    rooms,
    error,
    connected,
    opened,
    refetch,
    refetching,
    isRefetching,
    configReloads,
    beginRequest,
  }
}
