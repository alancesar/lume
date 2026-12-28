// The Tuya Cloud step (Paper: Onboarding / 2 Tuya Cloud). The Access ID and
// Secret live only in this component's state: no storage, URL, history or
// logs, and they are gone once it unmounts.

import { ChevronDown, LoaderCircle, Lock } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { importFromCloud } from '@/api/client'
import type { CloudImportResult, TuyaRegion } from '@/api/types'
import { PRIMARY_BUTTON } from '@/lib/buttons'
import { cn } from '@/lib/utils'
import {
  REGIONS,
  importFailure,
  validateCredentials,
  type Credentials,
  type FieldErrors,
} from './credentials'
import { Field, fieldAria, fieldControl } from './Field'
import { ImportResultScreen } from './ImportResultScreen'
import { InlineAlert, type InlineAlertProps } from './InlineAlert'
import { OnboardingLayout } from './OnboardingLayout'
import { ScreenHeader } from './ScreenHeader'

export interface CloudImportProps {
  onBack: () => void
  /** The result's way out (`doneLabel`). */
  onDone: () => void
  /** "Ir para a casa" by default. */
  doneLabel?: string
  /** Result "Cadastrar manualmente": the manual step (this one unmounts). Without it, no button. */
  onManual?: () => void
  /** The server answered, even if the user has already left this screen. */
  onImported?: () => void
}

const EMPTY_FORM: Credentials = { access_id: '', secret: '', region: '' }

export function CloudImport({ onBack, onDone, doneLabel, onManual, onImported }: CloudImportProps) {
  const [values, setValues] = useState<Credentials>(EMPTY_FORM)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [alert, setAlert] = useState<InlineAlertProps | null>(null)
  const [importing, setImporting] = useState(false)
  const [result, setResult] = useState<CloudImportResult | null>(null)
  // Synchronous guard: a second submit before the re-render must not re-send.
  const inFlight = useRef(false)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  const set = (key: keyof Credentials) => (value: string) =>
    setValues((current) => ({ ...current, [key]: value }))

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (inFlight.current) return
    const found = validateCredentials(values)
    setErrors(found)
    setAlert(null)
    if (Object.keys(found).length > 0 || values.region === '') return
    inFlight.current = true
    setImporting(true)
    // Exactly these three keys, built here: nothing else rides along.
    const body = { access_id: values.access_id, secret: values.secret, region: values.region }
    importFromCloud(body).then(
      (imported) => {
        onImported?.()
        if (!live.current) return
        inFlight.current = false
        setImporting(false)
        setResult(imported)
      },
      (error: unknown) => {
        if (!live.current) return
        inFlight.current = false
        setImporting(false)
        const failure = importFailure(error, values)
        if ('alert' in failure) setAlert(failure.alert)
        else setErrors(failure.fields)
      },
    )
  }

  // The typed values stay in this component's state behind the result, so a
  // retry shows the form filled in again.
  if (result) {
    return (
      <ImportResultScreen
        result={result}
        onDone={onDone}
        doneLabel={doneLabel}
        onRetry={() => setResult(null)}
        onManual={onManual}
      />
    )
  }

  return (
    <OnboardingLayout>
      <ScreenHeader
        title="Importar da Tuya Cloud"
        subtitle="Passo 1 de 2 · credenciais"
        onBack={onBack}
        backDisabled={importing}
      />
      <form noValidate onSubmit={onSubmit}>
        <div className="flex flex-col gap-5 px-6 pt-8 lg:px-0">
          <Field
            id="cloud-access-id"
            label="Access ID"
            error={errors.access_id}
            disabled={importing}
          >
            <input
              {...fieldAria('cloud-access-id', errors.access_id)}
              type="text"
              disabled={importing}
              autoComplete="off"
              spellCheck={false}
              value={values.access_id}
              onChange={(e) => set('access_id')(e.target.value)}
              className={fieldControl(errors.access_id, { mono: true })}
            />
          </Field>
          <Field
            id="cloud-secret"
            label="Access Secret"
            error={errors.secret}
            disabled={importing}
            hint="Encontre os dois no seu projeto em iot.tuya.com."
          >
            <input
              {...fieldAria(
                'cloud-secret',
                errors.secret,
                'Encontre os dois no seu projeto em iot.tuya.com.',
              )}
              type="password"
              disabled={importing}
              autoComplete="off"
              value={values.secret}
              onChange={(e) => set('secret')(e.target.value)}
              className={fieldControl(errors.secret, { mono: true })}
            />
          </Field>
          <Field id="cloud-region" label="Região" error={errors.region} disabled={importing}>
            <div className="relative">
              <select
                {...fieldAria('cloud-region', errors.region)}
                disabled={importing}
                value={values.region}
                onChange={(e) => set('region')(e.target.value as TuyaRegion | '')}
                className={`${fieldControl(errors.region, { empty: values.region === '' })} appearance-none pr-[46px]`}
              >
                <option value="">Escolha a região</option>
                {REGIONS.map(([code, label]) => (
                  <option key={code} value={code} className="text-foreground">
                    {label}
                  </option>
                ))}
              </select>
              <ChevronDown
                size={18}
                className="pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 text-muted"
                aria-hidden
              />
            </div>
          </Field>
          {alert && <InlineAlert {...alert} />}
        </div>
        <div className="flex flex-col gap-4 px-6 pt-8 lg:px-0">
          <button
            type="submit"
            aria-busy={importing}
            className={cn(PRIMARY_BUTTON, importing && 'opacity-85')}
          >
            {importing && (
              <LoaderCircle size={18} strokeWidth={2.2} className="animate-spin" aria-hidden />
            )}
            {importing ? 'Importando lâmpadas…' : 'Importar lâmpadas'}
          </button>
          <div className="flex items-start gap-2.5">
            <Lock size={16} strokeWidth={2} className="mt-0.5 shrink-0 text-muted" aria-hidden />
            <p className="text-caption leading-[19px] text-muted">
              {importing
                ? 'Buscando suas lâmpadas na Tuya Cloud. Pode levar até 20 segundos.'
                : 'O ID e o Secret não são salvos. Guardamos só as chaves locais das lâmpadas, criptografadas neste servidor.'}
            </p>
          </div>
        </div>
      </form>
    </OnboardingLayout>
  )
}
