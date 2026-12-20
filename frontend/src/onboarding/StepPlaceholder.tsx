// Stand-in for the Tuya Cloud and manual steps until their forms land
// (issue #44, slices 2 and 3): the step title and a way back to welcome.

import { ChevronLeft } from 'lucide-react'
import { OnboardingLayout } from './OnboardingLayout'

export function StepPlaceholder({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <OnboardingLayout>
      <div className="flex flex-col gap-3 px-6 pt-[30px] lg:px-0 lg:pt-0">
        <button
          type="button"
          aria-label="Voltar"
          onClick={onBack}
          className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-surface text-foreground focus-visible:outline-2 focus-visible:outline-accent"
        >
          <ChevronLeft size={20} aria-hidden />
        </button>
        <h1 className="pt-3 text-headline leading-9 font-bold tracking-[-0.02em] text-foreground">
          {title}
        </h1>
        <p className="text-body leading-[22px] text-muted">Em breve</p>
      </div>
    </OnboardingLayout>
  )
}
