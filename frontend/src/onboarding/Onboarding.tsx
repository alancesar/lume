// Onboarding while GET /api/onboarding/status says pending: welcome, then the
// chosen step: the Tuya Cloud import or the manual registration.

import { useCallback, useEffect, useRef } from 'react'
import { CloudImport } from './CloudImport'
import { ManualRegistration } from './ManualRegistration'
import { useOnboardingStep } from './useOnboardingStep'
import { WelcomeScreen } from './WelcomeScreen'

export interface OnboardingProps {
  /** Lamps were stored: the gate checks the status again (and shows the Home). */
  onDone: () => void
}

export function Onboarding({ onDone }: OnboardingProps) {
  const { step, open, toManual, back } = useOnboardingStep()
  // A lamp was stored but its result screen is still up. The browser's back
  // gesture there would leave the user in onboarding, so the gate checks again.
  const unfinished = useRef(false)
  const onStored = useCallback(() => {
    unfinished.current = true
  }, [])
  useEffect(() => {
    if (step !== 'welcome' || !unfinished.current) return
    unfinished.current = false
    onDone()
  }, [step, onDone])

  switch (step) {
    case 'cloud':
      return <CloudImport onBack={back} onDone={onDone} onManual={toManual} />
    case 'manual':
      return <ManualRegistration onBack={back} onDone={onDone} onStored={onStored} />
    case 'welcome':
      return <WelcomeScreen onChoose={open} />
  }
}
