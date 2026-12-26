// Asks GET /api/onboarding/status on mount (and again on retry) and says where
// the app goes: `home` when onboarded or on 503 (fake mode: no device store,
// so there is nothing to onboard), `onboarding` when pending, `error` on
// anything else (network, timeout, other statuses). Once it settles on `home`
// or `onboarding` nothing checks again.
//
// Lamps stored without a config.yaml mean that its first write failed. The gate
// asks for it once more, so a reload is never stuck on a form that answers 409.

import { useCallback, useEffect, useRef, useState } from 'react'
import { createInitialConfig, getOnboardingStatus } from '@/api/client'
import { UnavailableError } from '@/api/errors'

export type GateState = 'checking' | 'home' | 'onboarding' | 'error'

export interface OnboardingGate {
  state: GateState
  /** A retry is in flight (the error screen stays up meanwhile). */
  retrying: boolean
  retry: () => void
}

export function useOnboardingGate(): OnboardingGate {
  const [state, setState] = useState<GateState>('checking')
  const [attempt, setAttempt] = useState(0)
  const [retrying, setRetrying] = useState(false)
  // Synchronous guard: a second click before the re-render must not re-check.
  const inFlight = useRef(false)

  useEffect(() => {
    let live = true
    inFlight.current = true
    const settle = (next: GateState) => {
      if (!live) return
      inFlight.current = false
      setRetrying(false)
      setState(next)
    }
    const check = async (): Promise<GateState> => {
      const status = await getOnboardingStatus()
      if (status.onboarded) return 'home'
      if (!live || status.device_count === 0 || status.has_config) return 'onboarding'
      const { initial_config } = await createInitialConfig()
      return initial_config === 'created' || initial_config === 'exists' ? 'home' : 'onboarding'
    }
    check().then(settle, (error: unknown) =>
      settle(error instanceof UnavailableError ? 'home' : 'error'),
    )
    return () => {
      live = false
    }
  }, [attempt])

  const retry = useCallback(() => {
    if (inFlight.current) return
    inFlight.current = true
    setRetrying(true)
    setAttempt((n) => n + 1)
  }, [])

  return { state, retrying, retry }
}
