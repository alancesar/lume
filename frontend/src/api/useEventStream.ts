// SSE hook for GET /api/events (ADR-03; backend/src/smarthouse/api/events.py).
//
// The server has no replay, so the state is refetched on every (re)connect,
// and also on `config.reloaded` and `resync`. The browser retries a dropped
// stream by itself (readyState CONNECTING, `retry: 3000`); when it gives up
// (CLOSED) the stream is recreated here with a 1 s to 30 s backoff, which
// resets after a successful open.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Lamp, LampOnlineEvent, StreamEventName } from './types'

export interface EventStreamHandlers {
  /** Refetch GET /api/state: called on every open, on config.reloaded and on resync. */
  onRefetch: () => void
  onLampUpdated?: (lamp: Lamp) => void
  onLampOnline?: (event: LampOnlineEvent) => void
  /** Called on config.reloaded, after onRefetch (the YAML editor refetches its text). */
  onConfigReloaded?: () => void
}

export interface EventStreamStatus {
  /** The stream is open now. */
  connected: boolean
  /** The stream opened at least once (a drop before that is not a reconnect). */
  opened: boolean
}

export const EVENTS_URL = '/api/events'
export const MIN_BACKOFF_MS = 1000
export const MAX_BACKOFF_MS = 30000

function parse(event: Event): unknown {
  try {
    return JSON.parse((event as MessageEvent<string>).data) as unknown
  } catch {
    return undefined
  }
}

export function useEventStream(
  handlers: EventStreamHandlers,
  url: string = EVENTS_URL,
): EventStreamStatus {
  const [connected, setConnected] = useState(false)
  const [opened, setOpened] = useState(false)
  const handlersRef = useRef(handlers)
  useLayoutEffect(() => {
    handlersRef.current = handlers
  })

  useEffect(() => {
    let source: EventSource | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    let backoff = MIN_BACKOFF_MS
    let disposed = false

    const listeners: Record<StreamEventName, (event: Event) => void> = {
      'lamp.updated': (event) => {
        const lamp = parse(event)
        if (lamp !== undefined) handlersRef.current.onLampUpdated?.(lamp as Lamp)
      },
      'lamp.online': (event) => {
        const data = parse(event)
        if (data !== undefined) handlersRef.current.onLampOnline?.(data as LampOnlineEvent)
      },
      'config.reloaded': () => {
        handlersRef.current.onRefetch()
        handlersRef.current.onConfigReloaded?.()
      },
      resync: () => handlersRef.current.onRefetch(),
    }

    const connect = () => {
      const es = new EventSource(url)
      source = es
      for (const [name, listener] of Object.entries(listeners)) {
        es.addEventListener(name, listener)
      }
      es.onopen = () => {
        backoff = MIN_BACKOFF_MS
        setConnected(true)
        setOpened(true)
        handlersRef.current.onRefetch()
      }
      es.onerror = () => {
        setConnected(false)
        if (es.readyState !== EventSource.CLOSED || disposed) return
        es.close()
        const delay = backoff
        backoff = Math.min(backoff * 2, MAX_BACKOFF_MS)
        timer = setTimeout(connect, delay)
      }
    }

    connect()
    return () => {
      disposed = true
      clearTimeout(timer)
      source?.close()
    }
  }, [url])

  return { connected, opened }
}
