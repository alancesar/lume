// GET /api/onboarding/status failed (network, timeout, a status other than 503):
// Paper: Onboarding / 0 Falha ao verificar. "Tentar de novo" checks again.

import { RefreshCw, WifiOff } from 'lucide-react'
import { PRIMARY_BUTTON } from '@/lib/buttons'
import { OnboardingLayout } from './OnboardingLayout'

export interface OnboardingErrorProps {
  /** A check is in flight: busy, clicks ignored. */
  retrying: boolean
  onRetry: () => void
}

export function OnboardingError({ retrying, onRetry }: OnboardingErrorProps) {
  return (
    <OnboardingLayout
      mobileHeader={
        <header className="flex items-center px-6 pt-[30px]">
          <span className="text-title leading-[22px] font-semibold text-foreground">
            Smarthouse
          </span>
        </header>
      }
    >
      <div className="px-6 pt-5 lg:px-0 lg:pt-0">
        <div role="alert" className="flex flex-col items-start gap-3 rounded-md bg-surface p-6">
          <WifiOff size={24} strokeWidth={2} className="text-danger" aria-hidden />
          <div className="flex flex-col gap-1">
            <h2 className="text-title leading-[22px] font-semibold text-foreground">
              Não foi possível verificar a instalação
            </h2>
            <p className="text-body leading-5 text-muted">
              Sem conexão com o Smarthouse. Confira a rede e tente de novo.
            </p>
          </div>
        </div>
      </div>
      <div className="px-6 pt-4 lg:px-0">
        <button
          type="button"
          aria-busy={retrying}
          onClick={() => {
            if (!retrying) onRetry()
          }}
          className={PRIMARY_BUTTON}
        >
          <RefreshCw size={18} strokeWidth={2.2} aria-hidden />
          Tentar de novo
        </button>
      </div>
    </OnboardingLayout>
  )
}
