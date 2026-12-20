// Onboarding while GET /api/onboarding/status says pending: welcome, then the
// chosen step (placeholders until slices 2 and 3 of issue #44).

import { StepPlaceholder } from './StepPlaceholder'
import { useOnboardingStep } from './useOnboardingStep'
import { WelcomeScreen } from './WelcomeScreen'

export function Onboarding() {
  const { step, open, back } = useOnboardingStep()
  switch (step) {
    case 'cloud':
      return <StepPlaceholder title="Importar da Tuya Cloud" onBack={back} />
    case 'manual':
      return <StepPlaceholder title="Cadastrar manualmente" onBack={back} />
    case 'welcome':
      return <WelcomeScreen onChoose={open} />
  }
}
