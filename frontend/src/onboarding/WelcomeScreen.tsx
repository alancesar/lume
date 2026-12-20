// First onboarding step (Paper: Onboarding / 1 Boas-vindas): the two ways to
// bring the lamps in, and a note that the cloud credentials are not kept.

import { Cloud, Lock, Pencil } from 'lucide-react'
import { ChoiceCard } from './ChoiceCard'
import { OnboardingLayout } from './OnboardingLayout'

export function WelcomeScreen({ onChoose }: { onChoose: (step: 'cloud' | 'manual') => void }) {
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
      <div className="flex flex-col gap-4 px-6 pt-9 lg:px-0">
        <ChoiceCard
          icon={Cloud}
          iconTone="text-accent"
          badge="Recomendado"
          title="Importar da Tuya Cloud"
          description="Traz todas as suas lâmpadas de uma vez."
          onClick={() => onChoose('cloud')}
        />
        <ChoiceCard
          icon={Pencil}
          iconTone="text-foreground"
          title="Cadastrar manualmente"
          description="Informe o ID e a chave de cada lâmpada."
          onClick={() => onChoose('manual')}
        />
      </div>
      <div className="flex items-start gap-2.5 px-6 pt-7 lg:px-0">
        <Lock size={16} strokeWidth={2} className="mt-0.5 shrink-0 text-muted" aria-hidden />
        <p className="text-caption leading-[19px] text-muted">
          As credenciais da Tuya Cloud são usadas só nesta importação e não ficam salvas.
        </p>
      </div>
    </OnboardingLayout>
  )
}
