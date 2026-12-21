// Onboarding while GET /api/onboarding/status says pending: welcome, then the
// chosen step (the manual one is a placeholder until slice 3 of issue #44).

import { CloudImport } from './CloudImport'
import { StepPlaceholder } from './StepPlaceholder'
import { useOnboardingStep } from './useOnboardingStep'
import { WelcomeScreen } from './WelcomeScreen'

export interface OnboardingProps {
  /** The import is done: the gate checks the status again (and shows the Home). */
  onDone: () => void
}

export function Onboarding({ onDone }: OnboardingProps) {
  const { step, open, toManual, back } = useOnboardingStep()
  switch (step) {
    case 'cloud':
      return <CloudImport onBack={back} onDone={onDone} onManual={toManual} />
    case 'manual':
      return <StepPlaceholder title="Cadastrar manualmente" onBack={back} />
    case 'welcome':
      return <WelcomeScreen onChoose={open} />
  }
}
