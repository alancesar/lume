import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Lamp } from './types'
import { useEventStream, type EventStreamHandlers } from './useEventStream'

/** Minimal stand-in for the browser EventSource, driven by the tests. */
class FakeEventSource {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 2
  static instances: FakeEventSource[] = []

  readyState = FakeEventSource.CONNECTING
  closed = false
  onopen: ((ev: Event) => void) | null = null
  onerror: ((ev: Event) => void) | null = null
  readonly listeners = new Map<string, ((ev: MessageEvent) => void)[]>()

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this)
  }

  addEventListener(type: string, listener: (ev: MessageEvent) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }

  removeEventListener(type: string, listener: (ev: MessageEvent) => void): void {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((l) => l !== listener),
    )
  }

  close(): void {
    this.closed = true
    this.readyState = FakeEventSource.CLOSED
  }

  // Test helpers.
  open(): void {
    this.readyState = FakeEventSource.OPEN
    this.onopen?.(new Event('open'))
  }

  /** The browser retries by itself (readyState CONNECTING) unless it gave up (CLOSED). */
  fail(gaveUp: boolean): void {
    this.readyState = gaveUp ? FakeEventSource.CLOSED : FakeEventSource.CONNECTING
    this.onerror?.(new Event('error'))
  }

  emit(type: string, data: unknown): void {
    const raw = typeof data === 'string' ? data : JSON.stringify(data)
    for (const listener of this.listeners.get(type) ?? []) {
      listener(new MessageEvent(type, { data: raw }))
    }
  }
}

const lamp: Lamp = {
  id: 'ceiling',
  name: 'Teto',
  online: true,
  power: false,
  brightness: 50,
  color_temp: 0,
  color: null,
  mode: 'white',
}

function latest(): FakeEventSource {
  const source = FakeEventSource.instances.at(-1)
  if (!source) throw new Error('no EventSource created')
  return source
}

function setup(overrides: Partial<EventStreamHandlers> = {}) {
  const handlers = {
    onRefetch: vi.fn(),
    onLampUpdated: vi.fn(),
    onLampOnline: vi.fn(),
    ...overrides,
  }
  const hook = renderHook(() => useEventStream(handlers))
  return { handlers, ...hook }
}

beforeEach(() => {
  vi.useFakeTimers()
  FakeEventSource.instances = []
  vi.stubGlobal('EventSource', FakeEventSource)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('useEventStream', () => {
  it('connects to /api/events and listens to the 4 event types', () => {
    setup()
    expect(FakeEventSource.instances).toHaveLength(1)
    expect(latest().url).toBe('/api/events')
    expect([...latest().listeners.keys()].sort()).toEqual([
      'config.reloaded',
      'lamp.online',
      'lamp.updated',
      'resync',
    ])
  })

  it('refetches the state on the first open and reports connected', () => {
    const { handlers, result } = setup()
    expect(handlers.onRefetch).not.toHaveBeenCalled()
    expect(result.current.connected).toBe(false)
    act(() => latest().open())
    expect(handlers.onRefetch).toHaveBeenCalledTimes(1)
    expect(result.current.connected).toBe(true)
  })

  it('refetches again on every reconnect done by the browser', () => {
    const { handlers, result } = setup()
    act(() => latest().open())
    act(() => latest().fail(false))
    expect(result.current.connected).toBe(false)
    expect(FakeEventSource.instances).toHaveLength(1) // the browser retries by itself
    act(() => latest().open())
    expect(handlers.onRefetch).toHaveBeenCalledTimes(2)
    expect(result.current.connected).toBe(true)
  })

  it('recreates a closed stream with backoff from 1 s to 30 s and refetches on open', () => {
    const { handlers } = setup()
    const delays = [1000, 2000, 4000, 8000, 16000, 30000, 30000]
    for (const delay of delays) {
      const before = FakeEventSource.instances.length
      act(() => latest().fail(true))
      expect(latest().closed).toBe(true)
      act(() => vi.advanceTimersByTime(delay - 1))
      expect(FakeEventSource.instances).toHaveLength(before)
      act(() => vi.advanceTimersByTime(1))
      expect(FakeEventSource.instances).toHaveLength(before + 1)
    }
    expect(handlers.onRefetch).not.toHaveBeenCalled()
    act(() => latest().open())
    expect(handlers.onRefetch).toHaveBeenCalledTimes(1)
  })

  it('resets the backoff after a successful open', () => {
    setup()
    act(() => latest().fail(true))
    act(() => vi.advanceTimersByTime(1000))
    act(() => latest().fail(true))
    act(() => vi.advanceTimersByTime(2000))
    act(() => latest().open())
    const before = FakeEventSource.instances.length
    act(() => latest().fail(true))
    act(() => vi.advanceTimersByTime(1000))
    expect(FakeEventSource.instances).toHaveLength(before + 1)
  })

  it('passes lamp.updated and lamp.online payloads to the handlers', () => {
    const { handlers } = setup()
    act(() => latest().open())
    act(() => latest().emit('lamp.online', { id: 'ceiling', online: false }))
    act(() => latest().emit('lamp.updated', lamp))
    expect(handlers.onLampOnline).toHaveBeenCalledWith({ id: 'ceiling', online: false })
    expect(handlers.onLampUpdated).toHaveBeenCalledWith(lamp)
  })

  it('refetches on config.reloaded and on resync', () => {
    const { handlers } = setup()
    act(() => latest().emit('config.reloaded', { at: '2026-12-19T12:00:00+00:00' }))
    expect(handlers.onRefetch).toHaveBeenCalledTimes(1)
    act(() => latest().emit('resync', {}))
    expect(handlers.onRefetch).toHaveBeenCalledTimes(2)
  })

  it('ignores an event whose data is not JSON', () => {
    const { handlers } = setup()
    expect(() => act(() => latest().emit('lamp.updated', '{not json'))).not.toThrow()
    expect(handlers.onLampUpdated).not.toHaveBeenCalled()
  })

  it('uses the latest handlers without reconnecting on re-render', () => {
    const first = vi.fn()
    const second = vi.fn()
    const { rerender } = renderHook(({ onRefetch }) => useEventStream({ onRefetch }), {
      initialProps: { onRefetch: first },
    })
    rerender({ onRefetch: second })
    expect(FakeEventSource.instances).toHaveLength(1)
    act(() => latest().open())
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('closes the stream and cancels a pending reconnect on unmount', () => {
    const { unmount } = setup()
    act(() => latest().fail(true))
    unmount()
    expect(latest().closed).toBe(true)
    act(() => vi.advanceTimersByTime(60000))
    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('closes an open stream on unmount', () => {
    const { unmount } = setup()
    act(() => latest().open())
    unmount()
    expect(latest().closed).toBe(true)
  })
})
