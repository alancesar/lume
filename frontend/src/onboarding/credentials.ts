// Pure parts of the Tuya Cloud step: the regions, the client validation (the
// backend takes 1–128 characters, not blank) and, later, the error mapping.

import type { TuyaRegion } from '@/api/types'

export const REGIONS: [TuyaRegion, string][] = [
  ['cn', 'China'],
  ['us', 'Américas (Oeste)'],
  ['us-e', 'Américas (Leste)'],
  ['eu', 'Europa (Central)'],
  ['eu-w', 'Europa (Oeste)'],
  ['in', 'Índia'],
  ['sg', 'Singapura'],
]

export interface Credentials {
  access_id: string
  secret: string
  /** Empty until one is chosen. */
  region: TuyaRegion | ''
}

export type FieldErrors = Partial<Record<keyof Credentials, string>>

export const EMPTY = 'Preencha este campo.'
export const TOO_LONG = 'Use até 128 caracteres.'
const MAX_LENGTH = 128

function textError(value: string): string | undefined {
  if (value.trim() === '') return EMPTY
  if (value.length > MAX_LENGTH) return TOO_LONG
  return undefined
}

export function validateCredentials(values: Credentials): FieldErrors {
  const errors: FieldErrors = {}
  const accessId = textError(values.access_id)
  if (accessId) errors.access_id = accessId
  const secret = textError(values.secret)
  if (secret) errors.secret = secret
  if (values.region === '') errors.region = EMPTY
  return errors
}
