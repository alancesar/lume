// The Tuya Cloud step when the credentials are remembered (Paper: Onboarding /
// 2 Salvas): the region they use, "Esquecer" and the two ways to import. The
// server never sends the Access ID or the Secret back, so neither is here.

import { KeyRound, LoaderCircle } from 'lucide-react'
import type { TuyaRegion } from '@/api/types'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '@/lib/buttons'
import { cn } from '@/lib/utils'
import { regionLabel } from './credentials'
import { InlineAlert, type InlineAlertProps } from './InlineAlert'
import { LockNote } from './LockNote'

export interface SavedCredentialsProps {
  region: TuyaRegion
  alert: InlineAlertProps | null
  importing: boolean
  forgetting: boolean
  onImport: () => void
  onUseOther: () => void
  onForget: () => void
}

export function SavedCredentials({
  region,
  alert,
  importing,
  forgetting,
  onImport,
  onUseOther,
  onForget,
}: SavedCredentialsProps) {
  const busy = importing || forgetting
  return (
    <>
      <div className="flex flex-col gap-5 px-6 pt-8 lg:px-0">
        <div className="flex items-center gap-3 rounded-[14px] bg-surface py-3 pr-1 pl-4">
          <KeyRound size={20} className="shrink-0 text-muted" aria-hidden />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h2 className="text-body leading-5 font-semibold text-foreground">
              Credenciais salvas
            </h2>
            <p className="text-caption leading-[18px] text-muted">Região: {regionLabel(region)}</p>
          </div>
          <button
            type="button"
            aria-label="Esquecer credenciais"
            disabled={busy}
            onClick={onForget}
            className={cn(
              'h-11 shrink-0 rounded-[14px] px-3 text-caption leading-[18px] font-semibold text-danger',
              'focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40',
            )}
          >
            Esquecer
          </button>
        </div>
        {alert && <InlineAlert {...alert} />}
      </div>
      <div className="flex flex-col gap-4 px-6 pt-8 lg:px-0">
        <div className="flex flex-col gap-3">
          <button
            type="button"
            aria-busy={importing}
            disabled={forgetting}
            onClick={onImport}
            className={cn(PRIMARY_BUTTON, 'disabled:opacity-40', importing && 'opacity-85')}
          >
            {importing && (
              <LoaderCircle size={18} strokeWidth={2.2} className="animate-spin" aria-hidden />
            )}
            {importing ? 'Importando lâmpadas…' : 'Importar lâmpadas'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onUseOther}
            className={cn(SECONDARY_BUTTON, 'disabled:opacity-40')}
          >
            Usar outras credenciais
          </button>
        </div>
        <LockNote>
          {importing
            ? 'Buscando suas lâmpadas na Tuya Cloud. Pode levar até 20 segundos.'
            : 'O ID e o Secret estão salvos neste servidor, criptografados. Esquecer apaga só as credenciais: as lâmpadas continuam funcionando.'}
        </LockNote>
      </div>
    </>
  )
}
