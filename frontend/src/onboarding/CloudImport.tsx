// The Tuya Cloud step (Paper: Onboarding / 2 Tuya Cloud, 2 Lembrar, 2 Salvas).
// What is typed lives only in this component's state: no storage, URL, history
// or logs, and it is gone once it unmounts. With "Lembrar credenciais" the server
// keeps it, encrypted, and this step opens on SavedCredentials instead of the form.

import { ChevronDown, LoaderCircle } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  forgetCredentials,
  getSavedCredentials,
  importFromCloud,
  importWithSavedCredentials,
} from '@/api/client'
import type { CloudImportRequest, CloudImportResult, TuyaRegion } from '@/api/types'
import { PRIMARY_BUTTON } from '@/lib/buttons'
import { cn } from '@/lib/utils'
import { Checkbox } from './Checkbox'
import {
  NONE_SAVED,
  REGIONS,
  importFailure,
  noneSaved,
  savedImportAlert,
  serverAlert,
  validateCredentials,
  type Credentials,
  type FieldErrors,
} from './credentials'
import { Field, fieldAria, fieldControl } from './Field'
import { ImportResultScreen } from './ImportResultScreen'
import { InlineAlert, type InlineAlertProps } from './InlineAlert'
import { LockNote } from './LockNote'
import { OnboardingLayout } from './OnboardingLayout'
import { SavedCredentials } from './SavedCredentials'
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

const WAIT_NOTE = 'Buscando suas lâmpadas na Tuya Cloud. Pode levar até 20 segundos.'
const FORM_NOTE =
  'O ID e o Secret não são salvos. Guardamos só as chaves locais das lâmpadas, criptografadas neste servidor.'
const REMEMBER_NOTE =
  'O ID e o Secret ficam salvos neste servidor, criptografados. Quem copiar a pasta de dados inteira também terá acesso ao seu projeto na Tuya Cloud.'

const EMPTY_FORM: Credentials = { access_id: '', secret: '', region: '' }

/** `checking`: asking the server whether it remembers the credentials. */
type View = 'checking' | 'saved' | 'form'

export function CloudImport({ onBack, onDone, doneLabel, onManual, onImported }: CloudImportProps) {
  const [view, setView] = useState<View>('checking')
  /** The region of the remembered credentials; null when there are none. */
  const [savedRegion, setSavedRegion] = useState<TuyaRegion | null>(null)
  const [remember, setRemember] = useState(false)
  const [forgetting, setForgetting] = useState(false)
  // The form replaced the saved view, whose focused button is gone.
  const [focusForm, setFocusForm] = useState(false)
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
  useEffect(() => {
    let current = true
    getSavedCredentials().then(
      ({ region }) => {
        if (!current) return
        setSavedRegion(region)
        setView(region ? 'saved' : 'form')
      },
      // Not worth an error of its own: the form works, and importing tells what is wrong.
      () => current && setView('form'),
    )
    return () => {
      current = false
    }
  }, [])

  const set = (key: keyof Credentials) => (value: string) =>
    setValues((current) => ({ ...current, [key]: value }))

  const openForm = (notice: InlineAlertProps | null = null) => {
    setValues(EMPTY_FORM)
    setErrors({})
    setRemember(false)
    setAlert(notice)
    setFocusForm(true)
    setView('form')
  }

  const run = (send: () => Promise<CloudImportResult>, onError: (error: unknown) => void) => {
    inFlight.current = true
    setImporting(true)
    setAlert(null)
    send().then(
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
        onError(error)
      },
    )
  }

  const onImportSaved = () => {
    if (inFlight.current) return
    run(importWithSavedCredentials, (error) => {
      if (noneSaved(error)) {
        setSavedRegion(null)
        openForm(NONE_SAVED)
      } else {
        setAlert(savedImportAlert(error))
      }
    })
  }

  const onForget = () => {
    if (inFlight.current) return
    inFlight.current = true
    setForgetting(true)
    setAlert(null)
    const settle = (then: () => void) => {
      if (!live.current) return
      inFlight.current = false
      setForgetting(false)
      then()
    }
    forgetCredentials().then(
      () =>
        settle(() => {
          setSavedRegion(null)
          openForm()
        }),
      (error: unknown) => settle(() => setAlert(serverAlert(error))),
    )
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (inFlight.current) return
    const found = validateCredentials(values)
    setErrors(found)
    setAlert(null)
    if (Object.keys(found).length > 0 || values.region === '') return
    // Built here, key by key: nothing else rides along.
    const { access_id, secret, region } = values
    const body: CloudImportRequest = { access_id, secret, region }
    if (remember) body.remember = true
    run(
      async () => {
        const imported = await importFromCloud(body)
        if (remember) setSavedRegion(region)
        return imported
      },
      (error) => {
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

  // "Voltar" from "Usar outras credenciais" returns to the saved ones.
  const backToSaved = () => {
    setAlert(null)
    setView('saved')
  }
  const header = (
    <ScreenHeader
      title="Importar da Tuya Cloud"
      subtitle="Passo 1 de 2 · credenciais"
      onBack={view === 'form' && savedRegion ? backToSaved : onBack}
      backDisabled={importing}
    />
  )

  if (view === 'checking') {
    return (
      <OnboardingLayout>
        {header}
        <div
          role="status"
          aria-label="Verificando credenciais salvas"
          className="flex justify-center px-6 pt-14 pb-6 lg:px-0"
        >
          <LoaderCircle
            size={22}
            strokeWidth={2.2}
            className="animate-spin text-muted"
            aria-hidden
          />
        </div>
      </OnboardingLayout>
    )
  }

  if (view === 'saved' && savedRegion) {
    return (
      <OnboardingLayout>
        {header}
        <SavedCredentials
          region={savedRegion}
          alert={alert}
          importing={importing}
          forgetting={forgetting}
          onImport={onImportSaved}
          onUseOther={() => openForm()}
          onForget={onForget}
        />
      </OnboardingLayout>
    )
  }

  return (
    <OnboardingLayout>
      {header}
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
              autoFocus={focusForm}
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
          <Checkbox
            id="cloud-remember"
            label="Lembrar credenciais"
            hint="Para importar de novo sem digitar."
            checked={remember}
            onChange={setRemember}
            disabled={importing}
          />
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
          <LockNote>{importing ? WAIT_NOTE : remember ? REMEMBER_NOTE : FORM_NOTE}</LockNote>
        </div>
      </form>
    </OnboardingLayout>
  )
}
