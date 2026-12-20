// First onboarding step (Paper: Onboarding / 1 Boas-vindas).

import { OnboardingLayout } from './OnboardingLayout'

export function WelcomeScreen() {
  return (
    <OnboardingLayout>
      <div className="flex flex-col gap-3 px-6 pt-14 lg:px-0">
        <p className="text-caption leading-4 font-medium tracking-[0.04em] text-accent-text">
          BEM-VINDO
        </p>
        <h1 className="text-headline leading-9 font-bold tracking-[-0.02em] text-foreground">
          Vamos encontrar suas lâmpadas
        </h1>
        <p className="text-body leading-[22px] text-muted">
          Depois de importar, tudo funciona só na sua rede local.
        </p>
      </div>
    </OnboardingLayout>
  )
}
