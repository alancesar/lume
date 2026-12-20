import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTO_RETRY_MS, useAutoRetry } from './useAutoRetry'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

function setup(active: boolean, busy = () => false) {
  const retry = vi.fn()
  const hook = renderHook((props: { active: boolean }) => useAutoRetry(props.active, retry, busy), {
    initialProps: { active },
  })
  return { retry, ...hook }
}

describe('useAutoRetry', () => {
  it('retries every 10 s while active', () => {
    expect(AUTO_RETRY_MS).toBe(10_000)
    const { retry } = setup(true)
    vi.advanceTimersByTime(AUTO_RETRY_MS - 1)
    expect(retry).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(retry).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(AUTO_RETRY_MS)
    expect(retry).toHaveBeenCalledTimes(2)
  })

  it('never retries while inactive', () => {
    const { retry } = setup(false)
    vi.advanceTimersByTime(AUTO_RETRY_MS * 5)
    expect(retry).not.toHaveBeenCalled()
  })

  it('skips a tick while a request is in flight (no overlap)', () => {
    let busy = true
    const { retry } = setup(true, () => busy)
    vi.advanceTimersByTime(AUTO_RETRY_MS)
    expect(retry).not.toHaveBeenCalled()
    busy = false
    vi.advanceTimersByTime(AUTO_RETRY_MS)
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('stops on recovery (inactive) and on unmount', () => {
    const { retry, rerender, unmount } = setup(true)
    rerender({ active: false })
    vi.advanceTimersByTime(AUTO_RETRY_MS * 3)
    expect(retry).not.toHaveBeenCalled()
    rerender({ active: true })
    unmount()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(AUTO_RETRY_MS * 3)
    expect(retry).not.toHaveBeenCalled()
  })
})
