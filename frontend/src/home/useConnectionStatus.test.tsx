import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOWN_DELAY_MS, RECONNECTED_MS, useConnectionStatus } from './useConnectionStatus'

function setup(initial: { connected: boolean; opened: boolean }) {
  return renderHook(
    (props: { connected: boolean; opened: boolean }) =>
      useConnectionStatus(props.connected, props.opened),
    { initialProps: initial },
  )
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('useConnectionStatus', () => {
  it('waits 2 s and shows the reconnecting banner both for 2 s', () => {
    expect(DOWN_DELAY_MS).toBe(2000)
    expect(RECONNECTED_MS).toBe(2000)
  })

  it('stays idle before the stream ever opened, however long it is down', () => {
    const { result } = setup({ connected: false, opened: false })
    act(() => vi.advanceTimersByTime(60_000))
    expect(result.current).toBe('idle')
  })

  it('goes reconnecting only after 2 s down', () => {
    const { result, rerender } = setup({ connected: true, opened: true })
    expect(result.current).toBe('idle')
    rerender({ connected: false, opened: true })
    act(() => vi.advanceTimersByTime(DOWN_DELAY_MS - 1))
    expect(result.current).toBe('idle')
    act(() => vi.advanceTimersByTime(1))
    expect(result.current).toBe('reconnecting')
  })

  it('a short blip is never shown', () => {
    const { result, rerender } = setup({ connected: true, opened: true })
    rerender({ connected: false, opened: true })
    act(() => vi.advanceTimersByTime(DOWN_DELAY_MS - 1))
    rerender({ connected: true, opened: true })
    expect(result.current).toBe('idle')
    act(() => vi.advanceTimersByTime(10_000))
    expect(result.current).toBe('idle')
  })

  it('shows "reconnected" for 2 s after a real outage, then hides', () => {
    const { result, rerender } = setup({ connected: true, opened: true })
    rerender({ connected: false, opened: true })
    act(() => vi.advanceTimersByTime(DOWN_DELAY_MS))
    rerender({ connected: true, opened: true })
    expect(result.current).toBe('reconnected')
    act(() => vi.advanceTimersByTime(RECONNECTED_MS - 1))
    expect(result.current).toBe('reconnected')
    act(() => vi.advanceTimersByTime(1))
    expect(result.current).toBe('idle')
  })

  it('dropping again while "reconnected" hides it, then counts 2 s again', () => {
    const { result, rerender } = setup({ connected: true, opened: true })
    rerender({ connected: false, opened: true })
    act(() => vi.advanceTimersByTime(DOWN_DELAY_MS))
    rerender({ connected: true, opened: true })
    rerender({ connected: false, opened: true })
    expect(result.current).toBe('idle')
    act(() => vi.advanceTimersByTime(DOWN_DELAY_MS))
    expect(result.current).toBe('reconnecting')
  })

  it('clears its timers on unmount', () => {
    const { rerender, unmount } = setup({ connected: true, opened: true })
    rerender({ connected: false, opened: true })
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
