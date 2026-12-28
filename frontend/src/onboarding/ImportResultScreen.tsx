// The import result (Paper: Lâmpadas encontradas cG7/a2KW and its variants
// b3BW, b3EB, a2Q4, a2NQ, b3AM and Chave atualizada): the summary, the imported
// list, the lamps with a new key, "Já cadastradas", the discards with their reasons and the screen's actions.
// Devices never carry their key, and none is rendered.

import { clsx } from 'clsx'
import { CircleCheck, CircleMinus } from 'lucide-react'
import { useId, type ReactNode } from 'react'
import type { CloudImportResult } from '@/api/types'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '@/lib/buttons'
import {
  deviceName,
  discardCaption,
  discardTitle,
  existsTitle,
  reasonLabel,
  resultSummary,
  splitSkipped,
  updatedCaption,
  updatedTitle,
  type ResultScreen,
} from './importResult'
import { DeviceRow, SavedMark } from './DeviceRow'
import { InlineAlert, type InlineAlertProps } from './InlineAlert'
import { OnboardingLayout } from './OnboardingLayout'
import { ScreenHeader } from './ScreenHeader'

export interface ImportResultScreenProps {
  result: CloudImportResult
  /** The way out: in the onboarding, the gate checks the status again. */
  onDone: () => void
  /** "Ir para a casa" by default. */
  doneLabel?: string
  /** "Tentar de novo" / "Tentar outra conta": back to the filled form. */
  onRetry: () => void
  /** "Cadastrar manualmente": the manual step. Without it (importing again from
   * the editor), the way out takes its place. */
  onManual?: () => void
}

function Group({
  title,
  caption,
  children,
}: {
  title: string
  caption: string
  children: ReactNode
}) {
  const id = useId()
  return (
    <section aria-labelledby={id} className="flex flex-col px-6 pt-7 lg:px-0">
      <div className="flex flex-col gap-1 pb-3">
        <h3 id={id} className="text-body leading-5 font-semibold text-foreground">
          {title}
        </h3>
        <p className="text-caption leading-[18px] text-muted">{caption}</p>
      </div>
      <ul>{children}</ul>
    </section>
  )
}

interface Action {
  label: string
  onClick: () => void
}

function actionsFor(screen: ResultScreen, props: ImportResultScreenProps): Action[] {
  const done = { label: props.doneLabel ?? 'Ir para a casa', onClick: props.onDone }
  const retry = { label: 'Tentar de novo', onClick: props.onRetry }
  const manual = props.onManual ? { label: 'Cadastrar manualmente', onClick: props.onManual } : done
  switch (screen) {
    case 'imported':
    case 'reimport':
    case 'kept':
      return [done]
    case 'failed':
      return [retry]
    case 'unusable':
      return [manual, { label: 'Tentar outra conta', onClick: props.onRetry }]
    case 'empty':
      return [retry, manual]
  }
}

const ACTION_ALERT: Partial<Record<ResultScreen, InlineAlertProps>> = {
  failed: {
    title: 'Não foi possível criar a configuração',
    message: 'Tente de novo: as lâmpadas já salvas são mantidas e o cômodo “Casa” é criado.',
    tone: 'danger',
  },
  empty: {
    title: 'Confira a região',
    message: 'Ela precisa ser a mesma do data center do seu projeto na Tuya.',
    tone: 'notice',
  },
}

export function ImportResultScreen(props: ImportResultScreenProps) {
  const { result } = props
  const { screen, headline, body } = resultSummary(result)
  const { existing, discarded } = splitSkipped(result.skipped)
  const actionAlert = ACTION_ALERT[screen]
  const [primary, secondary] = actionsFor(screen, props)

  return (
    <OnboardingLayout>
      <ScreenHeader title="Lâmpadas encontradas" subtitle="Passo 2 de 2 · resultado" />
      <div
        className={clsx(
          'flex flex-col px-6 pt-7 pb-2 lg:px-0',
          body === null ? 'gap-4' : 'gap-1.5',
        )}
      >
        <h2 className="text-headline leading-9 font-bold tracking-[-0.02em] text-foreground">
          {headline}
        </h2>
        {body === null ? (
          <InlineAlert
            tone="notice"
            title="Sua configuração foi mantida"
            message="Já havia um config.yaml. Coloque as novas lâmpadas em um cômodo no editor de YAML."
          />
        ) : (
          <p className="text-body leading-[22px] text-muted">{body}</p>
        )}
      </div>

      {result.imported.length > 0 && (
        <ul aria-label="Lâmpadas importadas" className="flex flex-col px-6 pt-3 lg:px-0">
          {result.imported.map((device) => (
            <DeviceRow
              key={device.id}
              name={deviceName(device.name)}
              detail={device.id}
              mono
              tall
              mark={<SavedMark />}
            />
          ))}
        </ul>
      )}

      {result.updated.length > 0 && (
        <Group
          title={updatedTitle(result.updated.length)}
          caption={updatedCaption(result.updated.length)}
        >
          {result.updated.map((device) => (
            <DeviceRow
              key={device.id}
              name={deviceName(device.name)}
              detail={device.id}
              mono
              tall
              mark={<SavedMark />}
            />
          ))}
        </Group>
      )}

      {existing.length > 0 && (
        <Group title={existsTitle(existing.length)} caption="Continua como estava, sem mudanças.">
          {existing.map((device) => (
            <DeviceRow
              key={device.id}
              name={deviceName(device.name)}
              detail={device.id}
              mono
              tall
              mark={<CircleCheck size={20} className="text-muted" aria-hidden />}
            />
          ))}
        </Group>
      )}

      {discarded.length > 0 && (
        <Group
          // No lamp on the screen: the discards are just devices.
          title={discardTitle(
            discarded.length,
            result.imported.length + result.updated.length + existing.length === 0,
          )}
          caption={discardCaption(discarded.length)}
        >
          {discarded.map((device, i) => (
            <DeviceRow
              // `invalid` devices have no id, so the index keeps keys unique.
              key={`${i}-${device.id}`}
              name={deviceName(device.name)}
              detail={reasonLabel(device.reason)}
              mono={false}
              tall={false}
              mark={<CircleMinus size={20} className="text-muted" aria-hidden />}
            />
          ))}
        </Group>
      )}

      <div className={clsx('flex flex-col px-6 pt-6 lg:px-0', actionAlert ? 'gap-4' : 'gap-3')}>
        {actionAlert && <InlineAlert {...actionAlert} />}
        {primary && (
          <button type="button" onClick={primary.onClick} className={PRIMARY_BUTTON}>
            {primary.label}
          </button>
        )}
        {secondary && (
          <button type="button" onClick={secondary.onClick} className={SECONDARY_BUTTON}>
            {secondary.label}
          </button>
        )}
      </div>
    </OnboardingLayout>
  )
}
