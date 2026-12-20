// Which lamp is open, kept in `history.state` (no router library). Opening a
// lamp pushes one entry, so the phone's back gesture closes it (popstate);
// switching lamps replaces it. "Voltar" goes back only over an entry this
// session pushed: after a reload on an open lamp there may be no app entry
// behind it, so the selection is cleared in place instead of leaving the app.
// A lamp that is gone from the state is forgotten the same way (in place), so
// the next open pushes again and the id never reopens by itself.

import { useCallback, useEffect, useRef, useState } from 'react'

function lampFrom(state: unknown): string | null {
  if (typeof state === 'object' && state !== null && 'lamp' in state) {
    const { lamp } = state as { lamp: unknown }
    if (typeof lamp === 'string') return lamp
  }
  return null
}

export interface LampNavigation {
  selectedId: string | null
  open: (id: string) => void
  close: () => void
  /** Drop the selection and its history entry in place (the lamp is gone). */
  forget: () => void
}

export function useLampNavigation(): LampNavigation {
  const [selectedId, setSelectedId] = useState<string | null>(() => lampFrom(window.history.state))
  const current = useRef(selectedId)
  const pushed = useRef(false)

  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const id = lampFrom(event.state)
      current.current = id
      // Landing on a lamp entry by history means an app entry is behind it.
      pushed.current = id !== null
      setSelectedId(id)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const open = useCallback((id: string) => {
    if (current.current === null) {
      window.history.pushState({ lamp: id }, '')
      pushed.current = true
    } else {
      window.history.replaceState({ lamp: id }, '')
    }
    current.current = id
    setSelectedId(id)
  }, [])

  const forget = useCallback(() => {
    if (current.current === null) return
    window.history.replaceState(null, '')
    current.current = null
    pushed.current = false
    setSelectedId(null)
  }, [])

  const close = useCallback(() => {
    if (current.current === null) return
    if (pushed.current) {
      window.history.back() // popstate clears the selection
      return
    }
    forget()
  }, [forget])

  return { selectedId, open, close, forget }
}
