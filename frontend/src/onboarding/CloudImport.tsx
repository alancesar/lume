// The Tuya Cloud step (Paper: Onboarding / 2 Tuya Cloud). The Access ID and
// Secret live only in this component's state: no storage, URL, history or
// logs, and they are gone once it unmounts.

import { ChevronDown, Lock } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import type { TuyaRegion } from '@/api/types'
import { PRIMARY_BUTTON } from '@/lib/buttons'
import { REGIONS, validateCredentials, type Credentials, type FieldErrors } from './credentials'
import { Field, fieldAria, fieldControl } from './Field'
import { OnboardingLayout } from './OnboardingLayout'
import { ScreenHeader } from './ScreenHeader'

export interface CloudImportProps {
  onBack: () => void
  /** "Ir para a casa": the gate checks the status again. */
  onDone: () => void
}

const EMPTY_FORM: Credentials = { access_id: '', secret: '', region: '' }

export function CloudImport({ onBack }: CloudImportProps) {
  const [values, setValues] = useState<Credentials>(EMPTY_FORM)
  const [errors, setErrors] = useState<FieldErrors>({})

  const set = (key: keyof Credentials) => (value: string) =>
    setValues((current) => ({ ...current, [key]: value }))

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    const found = validateCredentials(values)
    setErrors(found)
  }

  return (
    <OnboardingLayout>
      <ScreenHeader
        title="Importar da Tuya Cloud"
        subtitle="Passo 1 de 2 · credenciais"
        onBack={onBack}
      />
      <form noValidate onSubmit={onSubmit}>
        <div className="flex flex-col gap-5 px-6 pt-8 lg:px-0">
          <Field id="cloud-access-id" label="Access ID" error={errors.access_id}>
            <input
              {...fieldAria('cloud-access-id', errors.access_id)}
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={values.access_id}
              onChange={(e) => set('access_id')(e.target.value)}
              className={fieldControl(errors.access_id, true)}
            />
          </Field>
          <Field
            id="cloud-secret"
            label="Access Secret"
            error={errors.secret}
            hint="Encontre os dois no seu projeto em iot.tuya.com."
          >
            <input
              {...fieldAria(
                'cloud-secret',
                errors.secret,
                'Encontre os dois no seu projeto em iot.tuya.com.',
              )}
              type="password"
              autoComplete="off"
              value={values.secret}
              onChange={(e) => set('secret')(e.target.value)}
              className={fieldControl(errors.secret, true)}
            />
          </Field>
          <Field id="cloud-region" label="Região" error={errors.region}>
            <div className="relative">
              <select
                {...fieldAria('cloud-region', errors.region)}
                value={values.region}
                onChange={(e) => set('region')(e.target.value as TuyaRegion | '')}
                className={`${fieldControl(errors.region)} appearance-none pr-11`}
              >
                <option value="">Escolha a região</option>
                {REGIONS.map(([code, label]) => (
                  <option key={code} value={code}>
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
        </div>
        <div className="flex flex-col gap-4 px-6 pt-8 lg:px-0">
          <button type="submit" className={PRIMARY_BUTTON}>
            Importar lâmpadas
          </button>
          <div className="flex items-start gap-2.5">
            <Lock size={16} strokeWidth={2} className="mt-0.5 shrink-0 text-muted" aria-hidden />
            <p className="text-caption leading-[19px] text-muted">
              O ID e o Secret não são salvos. Guardamos só as chaves locais das lâmpadas,
              criptografadas neste servidor.
            </p>
          </div>
        </div>
      </form>
    </OnboardingLayout>
  )
}
