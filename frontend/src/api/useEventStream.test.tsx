import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Lamp } from './types'
import { FakeEventSource } from '../test/FakeEventSource'
import { useEventStream, type EventStreamHandlers } from './useEventStream'

const lamp: Lamp = {
  id: 'ceiling',
  name: 'Teto',
  online: true,
  power: false,
  brightness: 50,
  color_temp: 0,
  color: null,
  mode: 'white',
  supports_color: true,
  supports_color_temp: true,
  last_color: null,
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

  it('tells onConfigReloaded on config.reloaded (only), after the refetch', () => {
    const onConfigReloaded = vi.fn()
    const { handlers } = setup({ onConfigReloaded })
    act(() => latest().emit('resync', {}))
    expect(onConfigReloaded).not.toHaveBeenCalled()
    act(() => latest().emit('config.reloaded', { at: '2026-12-20T10:00:00Z' }))
    expect(handlers.onRefetch).toHaveBeenCalledTimes(2)
    expect(onConfigReloaded).toHaveBeenCalledTimes(1)
  })

  it('refetches the state on the first open and reports connected', () => {
    const { handlers, result } = setup()
    expect(handlers.onRefetch).not.toHaveBeenCalled()
    expect(result.current.connected).toBe(false)
    act(() => latest().open())
    expect(handlers.onRefetch).toHaveBeenCalledTimes(1)
    expect(result.current.connected).toBe(true)
  })

  it('reports opened once the stream opened, and keeps it while it is down', () => {
    const { result } = setup()
    expect(result.current.opened).toBe(false)
    act(() => latest().fail(true)) // never opened yet (e.g. a 503)
    expect(result.current.opened).toBe(false)
    act(() => vi.advanceTimersByTime(1000))
    act(() => latest().open())
    expect(result.current.opened).toBe(true)
    act(() => latest().fail(false))
    expect(result.current).toEqual({ connected: false, opened: true })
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
