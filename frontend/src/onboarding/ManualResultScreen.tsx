// The manual step's result when the lamp is stored but in no room (Paper:
// Onboarding / 4 Manual / Falha na config and Config mantida). "Tentar de novo"
// only asks for the config again: sending the lamp again would be a 409.

import { LoaderCircle } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createInitialConfig } from '@/api/client'
import type { StoredDevice } from '@/api/types'
import { PRIMARY_BUTTON } from '@/lib/buttons'
import { cn } from '@/lib/utils'
import { UNREACHABLE } from './credentials'
import { DeviceRow, SavedMark } from './DeviceRow'
import { InlineAlert, type InlineAlertProps } from './InlineAlert'
import { OnboardingLayout } from './OnboardingLayout'
import { ScreenHeader } from './ScreenHeader'

export interface ManualResultScreenProps {
  device: Pick<StoredDevice, 'id' | 'name'>
  /** `failed`: no config.yaml was written; `exists`: there was one already. */
  config: 'failed' | 'exists'
  /** The gate checks the status again. */
  onDone: () => void
  /** The lamp is not stored any more (removed elsewhere): back to the form. */
  onRemoved: () => void
}

const CONFIG_FAILED: InlineAlertProps = {
  title: 'Não foi possível criar a configuração',
  message: 'Tente de novo: a lâmpada continua salva e o cômodo “Casa” é criado com ela.',
}

export function ManualResultScreen({ device, config, onDone, onRemoved }: ManualResultScreenProps) {
  const [kept, setKept] = useState(config === 'exists')
  const [alert, setAlert] = useState(CONFIG_FAILED)
  const [retrying, setRetrying] = useState(false)
  // Synchronous guard: a second click before the re-render must not re-send.
  const inFlight = useRef(false)
  // A retry got no usable answer, so it may have written the file after all.
  const unanswered = useRef(false)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  const onRetry = () => {
    if (inFlight.current) return
    inFlight.current = true
    setRetrying(true)
    const settle = () => {
      inFlight.current = false
      setRetrying(false)
    }
    createInitialConfig().then(
      ({ initial_config }) => {
        // Stays busy until the gate swaps the screen; also after leaving mid-retry.
        const created =
          initial_config === 'created' || (initial_config === 'exists' && unanswered.current)
        if (created) return onDone()
        if (!live.current) return
        settle()
        if (initial_config === 'exists') setKept(true)
        else if (initial_config === 'failed') setAlert(CONFIG_FAILED)
        else onRemoved()
      },
      () => {
        if (!live.current) return
        unanswered.current = true
        settle()
        setAlert(UNREACHABLE)
      },
    )
  }

  return (
    <OnboardingLayout>
      <ScreenHeader title="Cadastro manual" subtitle="Resultado" />
      <div className={cn('flex flex-col px-6 pt-7 pb-2 lg:px-0', kept ? 'gap-4' : 'gap-1.5')}>
        <h2 className="text-headline leading-9 font-bold tracking-[-0.02em] text-foreground">
          Lâmpada salva
        </h2>
        {kept ? (
          <InlineAlert
            tone="notice"
            title="Sua configuração foi mantida"
            message="Já havia um config.yaml. Coloque a nova lâmpada em um cômodo no editor de YAML."
          />
        ) : (
          <p className="text-body leading-[22px] text-muted">Mas o cômodo “Casa” não foi criado.</p>
        )}
      </div>
      <ul aria-label="Lâmpada salva" className="flex flex-col px-6 pt-3 lg:px-0">
        <DeviceRow name={device.name} detail={device.id} mono tall mark={<SavedMark />} />
      </ul>
      <div className="flex flex-col gap-4 px-6 pt-6 lg:px-0">
        {!kept && <InlineAlert {...alert} />}
        {kept ? (
          <button type="button" onClick={onDone} className={PRIMARY_BUTTON}>
            Ir para a casa
          </button>
        ) : (
          <button
            type="button"
            aria-busy={retrying}
            onClick={onRetry}
            className={cn(PRIMARY_BUTTON, retrying && 'opacity-85')}
          >
            {retrying && (
              <LoaderCircle size={18} strokeWidth={2.2} className="animate-spin" aria-hidden />
            )}
            Tentar de novo
          </button>
        )}
      </div>
    </OnboardingLayout>
  )
}
