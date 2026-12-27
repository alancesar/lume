// Which light has its "Luz" sheet open, kept in `history.state` (no router
// library). Opening it pushes one entry, so the phone's back gesture closes the
// sheet (popstate). Closing goes back only over an entry this session pushed:
// after a reload with the sheet open there may be no app entry behind it, so it
// is cleared in place instead of leaving the app. A light that is gone from the
// state is forgotten the same way (in place), so the next open pushes again and
// the sheet never reopens by itself.

import { useCallback, useEffect, useRef, useState } from 'react'

function lightFrom(state: unknown): string | null {
  if (typeof state === 'object' && state !== null && 'light' in state) {
    const { light } = state as { light: unknown }
    if (typeof light === 'string') return light
  }
  return null
}

export interface LightNavigation {
  /** The key of the light (`Light.key`). */
  openKey: string | null
  open: (key: string) => void
  close: () => void
  /** Close and drop the history entry in place (the light is gone). */
  forget: () => void
}

export function useLightNavigation(): LightNavigation {
  const [openKey, setOpenKey] = useState<string | null>(() => lightFrom(window.history.state))
  const current = useRef(openKey)
  const pushed = useRef(false)

  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const id = lightFrom(event.state)
      current.current = id
      // Landing on a light entry by history means an app entry is behind it.
      pushed.current = id !== null
      setOpenKey(id)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const open = useCallback((key: string) => {
    if (current.current === null) {
      window.history.pushState({ light: key }, '')
      pushed.current = true
    } else {
      window.history.replaceState({ light: key }, '')
    }
    current.current = key
    setOpenKey(key)
  }, [])

  const forget = useCallback(() => {
    if (current.current === null) return
    window.history.replaceState(null, '')
    current.current = null
    pushed.current = false
    setOpenKey(null)
  }, [])

  const close = useCallback(() => {
    if (current.current === null) return
    if (pushed.current) {
      window.history.back() // popstate closes it
      return
    }
    forget()
  }, [forget])

  return { openKey, open, close, forget }
}
