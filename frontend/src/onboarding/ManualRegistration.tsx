// The manual step (Paper: Onboarding / Cadastro manual): one lamp per form. The
// local key lives only in this component's state: no storage, URL, history or
// logs, and it is gone once the form is cleared or unmounts.

import { clsx } from 'clsx'
import { ChevronDown } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import type { ProtocolVersion } from '@/api/types'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '@/lib/buttons'
import { Field, fieldAria, fieldControl } from './Field'
import {
  EMPTY_DEVICE,
  VERSIONS,
  validateDevice,
  type DeviceErrors,
  type ManualDevice,
} from './manualDevice'
import { OnboardingLayout } from './OnboardingLayout'
import { ScreenHeader } from './ScreenHeader'

export interface ManualRegistrationProps {
  onBack: () => void
  /** The lamp is stored: the gate checks the status again. */
  onDone: () => void
}

const HINTS = {
  id: 'Está no app Tuya, nas informações do dispositivo.',
  local_key: 'Fica criptografada e não aparece de novo.',
  ip: 'Sem IP, a lâmpada é descoberta pela rede a cada 60 s.',
  version: 'Sem escolher, vale a descoberta na rede (ou 3.3).',
}

/** Ids and keys: no autofill, spelling or capitals. */
const CODE_INPUT = { autoComplete: 'off', spellCheck: false, autoCapitalize: 'none' } as const

export function ManualRegistration({ onBack }: ManualRegistrationProps) {
  const [values, setValues] = useState<ManualDevice>(EMPTY_DEVICE)
  const [errors, setErrors] = useState<DeviceErrors>({})

  const set = (key: keyof ManualDevice) => (value: string) =>
    setValues((current) => ({ ...current, [key]: value }))

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    setErrors(validateDevice(values))
  }

  const text = (key: 'name' | 'id' | 'local_key' | 'ip', label: string, hint?: string) => ({
    id: `manual-${key}`,
    label,
    hint,
    error: errors[key],
  })

  return (
    <OnboardingLayout>
      <ScreenHeader title="Cadastro manual" subtitle="Uma lâmpada por vez" onBack={onBack} />
      <form noValidate onSubmit={onSubmit}>
        <div className="flex flex-col gap-5 px-6 pt-8 lg:px-0">
          <Field {...text('name', 'Nome')}>
            <input
              {...fieldAria('manual-name', errors.name)}
              type="text"
              autoComplete="off"
              placeholder="Luminária do teto"
              value={values.name}
              onChange={(e) => set('name')(e.target.value)}
              className={fieldControl(errors.name)}
            />
          </Field>
          <Field {...text('id', 'Device ID', HINTS.id)}>
            <input
              {...fieldAria('manual-id', errors.id, HINTS.id)}
              {...CODE_INPUT}
              type="text"
              autoCorrect="off"
              value={values.id}
              onChange={(e) => set('id')(e.target.value)}
              className={fieldControl(errors.id, { mono: true })}
            />
          </Field>
          <Field {...text('local_key', 'Local key', HINTS.local_key)}>
            <input
              {...fieldAria('manual-local_key', errors.local_key, HINTS.local_key)}
              {...CODE_INPUT}
              type="password"
              value={values.local_key}
              onChange={(e) => set('local_key')(e.target.value)}
              className={fieldControl(errors.local_key, { mono: true })}
            />
          </Field>
          <Field {...text('ip', 'IP (opcional)', HINTS.ip)}>
            <input
              {...fieldAria('manual-ip', errors.ip, HINTS.ip)}
              type="text"
              autoComplete="off"
              spellCheck={false}
              placeholder="192.168.0.42"
              value={values.ip}
              onChange={(e) => set('ip')(e.target.value)}
              className={fieldControl(errors.ip, { mono: true })}
            />
          </Field>
          <Field id="manual-version" label="Versão do protocolo (opcional)" hint={HINTS.version}>
            <div className="relative">
              <select
                {...fieldAria('manual-version', undefined, HINTS.version)}
                value={values.version}
                onChange={(e) => set('version')(e.target.value as ProtocolVersion | '')}
                className={`${fieldControl(undefined, { empty: values.version === '' })} appearance-none pr-[46px]`}
              >
                <option value="">Detectar automaticamente</option>
                {VERSIONS.map((version) => (
                  <option key={version} value={version} className="text-foreground">
                    {version}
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
        {/* Primary first: stacked on top on mobile; row-reverse puts it right on desktop. */}
        <div className="flex flex-col gap-3 px-6 pt-7 lg:flex-row-reverse lg:px-0">
          <button type="submit" className={clsx(PRIMARY_BUTTON, 'lg:flex-1')}>
            Adicionar lâmpada
          </button>
          <button type="button" onClick={onBack} className={clsx(SECONDARY_BUTTON, 'lg:flex-1')}>
            Cancelar
          </button>
        </div>
      </form>
    </OnboardingLayout>
  )
}
