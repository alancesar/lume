// The one "stream down" signal shared by the Home banner and the desktop top bar,
// so they never disagree. Nothing before the stream ever opened; a drop shows
// only after DOWN_DELAY_MS (short blips never flicker); after a shown outage,
// "reconnected" lasts RECONNECTED_MS, then idle again.

import { useEffect, useState } from 'react'

export const DOWN_DELAY_MS = 2000
export const RECONNECTED_MS = 2000

export type ConnectionStatus = 'idle' | 'reconnecting' | 'reconnected'

export function useConnectionStatus(connected: boolean, opened: boolean): ConnectionStatus {
  const [status, setStatus] = useState<ConnectionStatus>('idle')
  const [seen, setSeen] = useState(connected)

  // Adjust during render when the connection flips (no effect round trip).
  if (connected !== seen) {
    setSeen(connected)
    if (connected && status === 'reconnecting') setStatus('reconnected')
    else if (!connected && status === 'reconnected') setStatus('idle')
  }

  useEffect(() => {
    if (!opened || connected) return
    const timer = setTimeout(() => setStatus('reconnecting'), DOWN_DELAY_MS)
    return () => clearTimeout(timer)
  }, [opened, connected])

  useEffect(() => {
    if (status !== 'reconnected') return
    const timer = setTimeout(() => setStatus('idle'), RECONNECTED_MS)
    return () => clearTimeout(timer)
  }, [status])

  return status
}
