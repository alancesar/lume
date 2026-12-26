// Pure parts of the manual step: the client validation (backend limits in
// devices.py: name 1–100, id 1–64, local_key 1–64, none blank; ip any IP;
// version 3.1–3.5), the exact request body and the save error mapping, which
// never shows the backend's text.

import { ConfigReportError, ConflictError } from '@/api/errors'
import type { DeviceCreateRequest, ProtocolVersion } from '@/api/types'
import { EMPTY, UNREACHABLE, serverAlert } from './credentials'
import type { InlineAlertProps } from './InlineAlert'

export const VERSIONS: ProtocolVersion[] = ['3.1', '3.2', '3.3', '3.4', '3.5']

export interface ManualDevice {
  name: string
  id: string
  local_key: string
  ip: string
  /** Empty: "Detectar automaticamente". */
  version: ProtocolVersion | ''
}

export type DeviceErrors = Partial<Record<keyof ManualDevice, string>>

export const EMPTY_DEVICE: ManualDevice = { name: '', id: '', local_key: '', ip: '', version: '' }

export const IP_INVALID = 'IP inválido. Use o formato 192.168.0.42.'
export const DUPLICATE_ID = 'Já existe uma lâmpada com este ID.'

type TextField = 'name' | 'id' | 'local_key'

const MAX_LENGTH: Record<TextField, number> = { name: 100, id: 64, local_key: 64 }

/** What is sent: name and id trimmed, the key exactly as typed. */
function sent(field: TextField, values: ManualDevice): string {
  return field === 'local_key' ? values.local_key : values[field].trim()
}

/** Code points, as Python's len() counts them, not UTF-16 units. */
function tooLong(field: TextField, values: ManualDevice): boolean {
  return [...sent(field, values)].length > MAX_LENGTH[field]
}

const tooLongMessage = (field: TextField) => `Use até ${MAX_LENGTH[field]} caracteres.`

const IPV4_PART = /^(0|[1-9]\d{0,2})$/

/** Strict dotted IPv4 (no leading zeros, as Python's ipaddress); with ":" the backend decides. */
function ipError(ip: string): string | undefined {
  const value = ip.trim()
  if (value === '' || value.includes(':')) return undefined
  const parts = value.split('.')
  const ok = parts.length === 4 && parts.every((p) => IPV4_PART.test(p) && Number(p) <= 255)
  return ok ? undefined : IP_INVALID
}

export function validateDevice(values: ManualDevice): DeviceErrors {
  const errors: DeviceErrors = {}
  for (const field of ['name', 'id', 'local_key'] as TextField[]) {
    if (values[field].trim() === '') errors[field] = EMPTY
    else if (tooLong(field, values)) errors[field] = tooLongMessage(field)
  }
  const ip = ipError(values.ip)
  if (ip) errors.ip = ip
  return errors
}

/** Exactly the five keys the backend takes (it refuses any other). */
export function deviceBody(values: ManualDevice): DeviceCreateRequest {
  const ip = values.ip.trim()
  return {
    id: sent('id', values),
    name: sent('name', values),
    local_key: values.local_key,
    ip: ip === '' ? null : ip,
    version: values.version === '' ? null : values.version,
  }
}

/** Either the one alert at the end of the form or errors on the named fields. */
export type SaveFailure = { alert: InlineAlertProps } | { fields: DeviceErrors }

const TEXT_FIELDS = new Set<string>(['name', 'id', 'local_key'])

export function saveFailure(error: unknown, values: ManualDevice): SaveFailure {
  if (error instanceof ConflictError) return { fields: { id: DUPLICATE_ID } }
  if (error instanceof ConfigReportError) {
    const named = error.report.issues.map((issue) => String(issue.path[0] ?? ''))
    // The root, version or a path we do not know: the one alert.
    const known = (key: string) => TEXT_FIELDS.has(key) || key === 'ip'
    if (named.length === 0 || !named.every(known)) return { alert: UNREACHABLE }
    const fields: DeviceErrors = {}
    for (const key of named) {
      if (key === 'ip') fields.ip = IP_INVALID
      else {
        const field = key as TextField
        fields[field] = tooLong(field, values) ? tooLongMessage(field) : EMPTY
      }
    }
    return { fields }
  }
  return { alert: serverAlert(error) }
}
