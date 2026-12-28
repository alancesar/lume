// Pure parts of the Tuya Cloud step: the regions, the client validation (the
// backend takes 1–128 characters, not blank) and the import error mapping,
// which never shows the backend's text.

import { ConfigReportError, NotFoundError, UnavailableError, UpstreamError } from '@/api/errors'
import type { TuyaRegion } from '@/api/types'
import type { InlineAlertProps } from './InlineAlert'

export const REGIONS: [TuyaRegion, string][] = [
  ['cn', 'China'],
  ['us', 'Américas (Oeste)'],
  ['us-e', 'Américas (Leste)'],
  ['eu', 'Europa (Central)'],
  ['eu-w', 'Europa (Oeste)'],
  ['in', 'Índia'],
  ['sg', 'Singapura'],
]

export function regionLabel(region: TuyaRegion): string {
  return REGIONS.find(([code]) => code === region)?.[1] ?? region
}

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

const REJECTED: InlineAlertProps = {
  title: 'A Tuya Cloud recusou as credenciais',
  message: 'Confira o Access ID, o Secret e a região do seu projeto em iot.tuya.com.',
}
const SAVED_REJECTED: InlineAlertProps = {
  title: 'A Tuya Cloud recusou as credenciais',
  message: 'Confira o projeto em iot.tuya.com ou use outras credenciais.',
}
/** Forgotten meanwhile, e.g. in another tab: the form takes over. */
export const NONE_SAVED: InlineAlertProps = {
  title: 'As credenciais não estão mais salvas',
  message: 'Informe o Access ID, o Secret e a região.',
  tone: 'notice',
}
const NO_ANSWER: InlineAlertProps = {
  title: 'A Tuya Cloud não respondeu',
  message: 'Pode ser instabilidade da nuvem ou da sua internet. Tente de novo em instantes.',
}
const IN_PROGRESS: InlineAlertProps = {
  title: 'Uma importação ainda está em andamento',
  message: 'Espere alguns segundos e tente de novo.',
  tone: 'notice',
}
export const UNREACHABLE: InlineAlertProps = {
  title: 'Não foi possível falar com o Smarthouse',
  message: 'Confira a rede e tente de novo.',
}
const STORE_UNUSABLE: InlineAlertProps = {
  title: 'O Smarthouse não conseguiu acessar os dados salvos',
  message: 'Sua rede está bem. O motivo está no log do servidor.',
}

/** The alert for an error no field or cloud message explains. */
export function serverAlert(error: unknown): InlineAlertProps {
  // The master key is missing, too open or does not open the stored keys.
  const unusable = error instanceof UnavailableError && error.detail === 'device store unavailable'
  return unusable ? STORE_UNUSABLE : UNREACHABLE
}

const FIELDS = new Set<string>(['access_id', 'secret', 'region'])

/** Either one alert above the button or errors on the fields the backend named. */
export type ImportFailure = { alert: InlineAlertProps } | { fields: FieldErrors }

export function importFailure(error: unknown, values: Credentials): ImportFailure {
  if (error instanceof ConfigReportError) {
    const paths = error.report.issues.map((issue) => issue.path)
    const named = paths.map((path) => (path.length === 1 ? String(path[0]) : ''))
    // A root issue (the cloud refused) or a path we do not know: the one alert.
    if (named.length === 0 || named.some((key) => !FIELDS.has(key))) return { alert: REJECTED }
    const fields: FieldErrors = {}
    for (const key of named as (keyof Credentials)[]) {
      fields[key] = key !== 'region' && values[key].length > MAX_LENGTH ? TOO_LONG : EMPTY
    }
    return { fields }
  }
  return { alert: importAlert(error) }
}

/** The alert for a failed import with the saved credentials. */
export function savedImportAlert(error: unknown): InlineAlertProps {
  return error instanceof ConfigReportError ? SAVED_REJECTED : importAlert(error)
}

export function noneSaved(error: unknown): boolean {
  return error instanceof NotFoundError
}

function importAlert(error: unknown): InlineAlertProps {
  if (error instanceof UpstreamError) return NO_ANSWER
  if (error instanceof UnavailableError && error.detail === 'cloud import in progress') {
    return IN_PROGRESS
  }
  return serverAlert(error)
}
