// The manual step (Paper: Onboarding / Cadastro manual): one lamp per form. The
// local key lives only in this component's state: no storage, URL, history or
// logs, and it is gone once the form is cleared or unmounts.

import { ChevronDown, LoaderCircle } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createDevice } from '@/api/client'
import type { CreatedDevice, ProtocolVersion } from '@/api/types'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '@/lib/buttons'
import { cn } from '@/lib/utils'
import { Field, fieldAria, fieldControl } from './Field'
import {
  EMPTY_DEVICE,
  VERSIONS,
  deviceBody,
  saveFailure,
  validateDevice,
  type DeviceErrors,
  type ManualDevice,
} from './manualDevice'
import { InlineAlert, type InlineAlertProps } from './InlineAlert'
import { ManualResultScreen, type ManualResultScreenProps } from './ManualResultScreen'
import { OnboardingLayout } from './OnboardingLayout'
import { ScreenHeader } from './ScreenHeader'

export interface ManualRegistrationProps {
  onBack: () => void
  /** The lamp is stored and in a room (or the user moves on): the gate checks the status again. */
  onDone: () => void
  /** The lamp is stored, but the result screen shows before `onDone`. */
  onStored?: () => void
}

const HINTS = {
  id: 'Está no app Tuya, nas informações do dispositivo.',
  local_key: 'Fica criptografada e não aparece de novo.',
  ip: 'Sem IP, a lâmpada é descoberta pela rede a cada 60 s.',
  version: 'Sem escolher, vale a descoberta na rede (ou 3.3).',
}

type Unplaced = Pick<ManualResultScreenProps, 'device' | 'config'>

/** The stored lamp when it is in no room, which needs its own screen; null when all went well. */
function unplaced({ id, name, initial_config: config }: CreatedDevice): Unplaced | null {
  return config === 'failed' || config === 'exists' ? { device: { id, name }, config } : null
}

/** Ids and keys: no autofill, spelling or capitals. */
const CODE_INPUT = { autoComplete: 'off', spellCheck: false, autoCapitalize: 'none' } as const

export function ManualRegistration({ onBack, onDone, onStored }: ManualRegistrationProps) {
  const [values, setValues] = useState<ManualDevice>(EMPTY_DEVICE)
  const [errors, setErrors] = useState<DeviceErrors>({})
  const [alert, setAlert] = useState<InlineAlertProps | null>(null)
  const [saving, setSaving] = useState(false)
  const [result, setResult] = useState<Unplaced | null>(null)
  // Synchronous guard: a second submit before the re-render must not re-send.
  const inFlight = useRef(false)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  const set = (key: keyof ManualDevice) => (value: string) =>
    setValues((current) => ({ ...current, [key]: value }))

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (inFlight.current) return
    const found = validateDevice(values)
    setErrors(found)
    setAlert(null)
    if (Object.keys(found).length > 0) return
    inFlight.current = true
    setSaving(true)
    createDevice(deviceBody(values)).then(
      (created) => {
        if (live.current) {
          inFlight.current = false
          setSaving(false)
          setValues(EMPTY_DEVICE) // the key goes with it
          const next = unplaced(created)
          if (next) {
            setResult(next)
            onStored?.()
            return
          }
        }
        // Even after leaving mid-save: the lamp is stored, so the gate checks again.
        onDone()
      },
      (error: unknown) => {
        if (!live.current) return
        inFlight.current = false
        setSaving(false)
        const failure = saveFailure(error, values)
        if ('alert' in failure) setAlert(failure.alert)
        else setErrors(failure.fields)
      },
    )
  }

  if (result) {
    return <ManualResultScreen {...result} onDone={onDone} onRemoved={() => setResult(null)} />
  }

  const text = (key: 'name' | 'id' | 'local_key' | 'ip', label: string, hint?: string) => ({
    id: `manual-${key}`,
    label,
    hint,
    error: errors[key],
    disabled: saving,
  })

  return (
    <OnboardingLayout>
      <ScreenHeader
        title="Cadastro manual"
        subtitle="Uma lâmpada por vez"
        onBack={onBack}
        backDisabled={saving}
      />
      <form noValidate onSubmit={onSubmit}>
        <div className="flex flex-col gap-5 px-6 pt-8 lg:px-0">
          <Field {...text('name', 'Nome')}>
            <input
              {...fieldAria('manual-name', errors.name)}
              type="text"
              disabled={saving}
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
              disabled={saving}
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
              disabled={saving}
              value={values.local_key}
              onChange={(e) => set('local_key')(e.target.value)}
              className={fieldControl(errors.local_key, { mono: true })}
            />
          </Field>
          <Field {...text('ip', 'IP (opcional)', HINTS.ip)}>
            <input
              {...fieldAria('manual-ip', errors.ip, HINTS.ip)}
              type="text"
              disabled={saving}
              autoComplete="off"
              spellCheck={false}
              placeholder="192.168.0.42"
              value={values.ip}
              onChange={(e) => set('ip')(e.target.value)}
              className={fieldControl(errors.ip, { mono: true })}
            />
          </Field>
          <Field
            id="manual-version"
            label="Versão do protocolo (opcional)"
            hint={HINTS.version}
            disabled={saving}
          >
            <div className="relative">
              <select
                {...fieldAria('manual-version', undefined, HINTS.version)}
                disabled={saving}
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
          {alert && <InlineAlert {...alert} />}
        </div>
        {/* Primary first: stacked on top on mobile; row-reverse puts it right on desktop. */}
        <div className="flex flex-col gap-3 px-6 pt-7 lg:flex-row-reverse lg:px-0">
          <button
            type="submit"
            aria-busy={saving}
            className={cn(PRIMARY_BUTTON, 'lg:flex-1', saving && 'opacity-85')}
          >
            {saving && (
              <LoaderCircle size={18} strokeWidth={2.2} className="animate-spin" aria-hidden />
            )}
            {saving ? 'Adicionando lâmpada…' : 'Adicionar lâmpada'}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={onBack}
            className={cn(SECONDARY_BUTTON, 'lg:flex-1 disabled:opacity-40')}
          >
            Cancelar
          </button>
        </div>
      </form>
    </OnboardingLayout>
  )
}
