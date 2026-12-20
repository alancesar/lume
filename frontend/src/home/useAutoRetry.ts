// Gentle retry for the Home network/server error screen: every AUTO_RETRY_MS
// while `active`, skipping a tick while a request is still in flight (`busy`),
// so retries never overlap. Stops when inactive (recovered) and on unmount.

import { useEffect, useLayoutEffect, useRef } from 'react'

export const AUTO_RETRY_MS = 10_000

export function useAutoRetry(active: boolean, retry: () => void, busy: () => boolean): void {
  const latest = useRef({ retry, busy })
  useLayoutEffect(() => {
    latest.current = { retry, busy }
  })

  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => {
      if (!latest.current.busy()) latest.current.retry()
    }, AUTO_RETRY_MS)
    return () => clearInterval(timer)
  }, [active])
}
