// Which screen is shown, Home, the YAML editor or the Tuya Cloud import, kept in `history.state` like
// the open light (useLightNavigation). Opening the editor pushes `{view:'config'}`
// on top of whatever entry is current (a `{light}` entry included), so the back
// gesture returns to it and the light hook restores that sheet on popstate.
// Leaving goes back only over an entry this session pushed; after a reload on
// the editor the entry is cleared in place instead of leaving the app. The import
// is opened from the editor and sits on top of it in the same way.

import { useCallback, useEffect, useRef, useState } from 'react'

export type View = 'home' | 'config' | 'import'

function viewFrom(state: unknown): View {
  if (typeof state === 'object' && state !== null && 'view' in state) {
    const { view } = state as { view: unknown }
    if (view === 'config' || view === 'import') return view
  }
  return 'home'
}

export interface ViewNavigation {
  view: View
  openConfig: () => void
  closeConfig: () => void
  openImport: () => void
  /** Back to the editor. */
  closeImport: () => void
}

export function useViewNavigation(): ViewNavigation {
  const [view, setView] = useState<View>(() => viewFrom(window.history.state))
  const current = useRef(view)
  const pushed = useRef(false)

  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const next = viewFrom(event.state)
      current.current = next
      pushed.current = next !== 'home'
      setView(next)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const openConfig = useCallback(() => {
    if (current.current === 'config') return
    window.history.pushState({ view: 'config' }, '')
    pushed.current = true
    current.current = 'config'
    setView('config')
  }, [])

  const closeConfig = useCallback(() => {
    if (current.current !== 'config') return
    if (pushed.current) {
      window.history.back() // popstate brings Home (and any open sheet) back
      return
    }
    window.history.replaceState(null, '')
    current.current = 'home'
    setView('home')
  }, [])

  const openImport = useCallback(() => {
    if (current.current !== 'config') return
    window.history.pushState({ view: 'import' }, '')
    pushed.current = true
    current.current = 'import'
    setView('import')
  }, [])

  const closeImport = useCallback(() => {
    if (current.current !== 'import') return
    if (pushed.current) {
      window.history.back() // popstate brings the editor back
      return
    }
    window.history.replaceState({ view: 'config' }, '')
    current.current = 'config'
    setView('config')
  }, [])

  return { view, openConfig, closeConfig, openImport, closeImport }
}
