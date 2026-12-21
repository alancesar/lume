// Which onboarding step is shown, kept in `history.state` as `{onboarding}`
// like the editor view (useViewNavigation): a choice pushes its step, so the
// back gesture returns to welcome. The cloud result can swap its entry for the
// manual step in place. Leaving goes back only over an entry this session
// pushed; after a reload on a step the entry is cleared in place.

import { useCallback, useEffect, useRef, useState } from 'react'

export type OnboardingStep = 'welcome' | 'cloud' | 'manual'

function stepFrom(state: unknown): OnboardingStep {
  if (typeof state === 'object' && state !== null && 'onboarding' in state) {
    const { onboarding } = state as { onboarding: unknown }
    if (onboarding === 'cloud' || onboarding === 'manual') return onboarding
  }
  return 'welcome'
}

export interface StepNavigation {
  step: OnboardingStep
  open: (step: 'cloud' | 'manual') => void
  /** Cloud result "Cadastrar manualmente": replaces the cloud entry, so "Voltar" still reaches welcome. */
  toManual: () => void
  back: () => void
}

export function useOnboardingStep(): StepNavigation {
  const [step, setStep] = useState<OnboardingStep>(() => stepFrom(window.history.state))
  const current = useRef(step)
  const pushed = useRef(false)

  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const next = stepFrom(event.state)
      current.current = next
      pushed.current = next !== 'welcome'
      setStep(next)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const open = useCallback((next: 'cloud' | 'manual') => {
    if (current.current !== 'welcome') return
    window.history.pushState({ onboarding: next }, '')
    pushed.current = true
    current.current = next
    setStep(next)
  }, [])

  const toManual = useCallback(() => {
    if (current.current !== 'cloud') return
    window.history.replaceState({ onboarding: 'manual' }, '')
    current.current = 'manual'
    setStep('manual')
  }, [])

  const back = useCallback(() => {
    if (current.current === 'welcome') return
    if (pushed.current) {
      window.history.back() // popstate brings welcome back
      return
    }
    window.history.replaceState(null, '')
    current.current = 'welcome'
    setStep('welcome')
  }, [])

  return { step, open, toManual, back }
}
