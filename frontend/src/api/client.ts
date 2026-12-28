// Typed client for the backend API under /api (PRD 01 section 6, ADR-11).
// Every failure is an `ApiError` subclass; see ./errors. Every call gives up after
// REQUEST_TIMEOUT_MS (TimeoutError) and aborts its fetch; only the cloud import
// waits IMPORT_TIMEOUT_MS. EventSource is not involved.

import {
  ApiError,
  ConfigReportError,
  ConflictError,
  NetworkError,
  NotFoundError,
  PayloadTooLargeError,
  TimeoutError,
  UnavailableError,
  UpstreamError,
} from './errors'
import type {
  CloudImportRequest,
  CloudImportResult,
  ConfigReport,
  ConfigText,
  CreatedDevice,
  DeviceCreateRequest,
  GroupCommandResult,
  InitialConfigResult,
  Lamp,
  LampCommand,
  OnboardingStatus,
  RoomCommand,
  RoomCommandResult,
  SavedCredentialsStatus,
  State,
} from './types'

const BASE = '/api'

export const REQUEST_TIMEOUT_MS = 10_000

/** The backend gives the Tuya Cloud up to 20 s; this leaves room for the rest. */
export const IMPORT_TIMEOUT_MS = 30_000

const DETAIL_ERRORS: Record<number, typeof ApiError> = {
  404: NotFoundError,
  409: ConflictError,
  502: UpstreamError,
  503: UnavailableError,
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown
  } catch {
    return undefined
  }
}

function isReport(body: unknown): body is ConfigReport {
  return (
    typeof body === 'object' &&
    body !== null &&
    Array.isArray((body as ConfigReport).issues) &&
    typeof (body as ConfigReport).valid === 'boolean'
  )
}

function detailOf(body: unknown): string | null {
  if (typeof body === 'object' && body !== null && 'detail' in body) {
    const { detail } = body as { detail: unknown }
    if (typeof detail === 'string') return detail
  }
  return null
}

async function toError(response: Response): Promise<ApiError> {
  const body = await readJson(response)
  const { status } = response
  if (status === 422 && isReport(body)) return new ConfigReportError(body)
  if (status === 413) return new PayloadTooLargeError(isReport(body) ? body : null)
  const detail = detailOf(body)
  const message = detail ?? `request failed with status ${status}`
  const ErrorType = DETAIL_ERRORS[status] ?? ApiError
  return new ErrorType(message, status, detail)
}

async function send<T>(path: string, init: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(BASE + path, init)
  } catch (cause) {
    throw new NetworkError(cause)
  }
  if (!response.ok) throw await toError(response)
  if (response.status === 204) return undefined as T
  try {
    return (await response.json()) as T
  } catch (cause) {
    throw new ApiError('invalid JSON in response', response.status, null, { cause })
  }
}

// A plain timer (not AbortSignal.timeout) so fake timers drive it in tests. The
// race settles even if fetch ignores the signal; the timer covers the body too.
async function request<T>(
  path: string,
  method = 'GET',
  body?: unknown,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController()
  const init: RequestInit = { method, signal: controller.signal }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new TimeoutError(timeoutMs))
      controller.abort()
    }, timeoutMs)
  })
  try {
    return await Promise.race([send<T>(path, init), timeout])
  } finally {
    clearTimeout(timer)
  }
}

const segment = encodeURIComponent

export function getState(): Promise<State> {
  return request<State>('/state')
}

export function sendLampCommand(id: string, command: LampCommand): Promise<Lamp> {
  return request<Lamp>(`/lamps/${segment(id)}/command`, 'POST', command)
}

export function sendRoomCommand(id: string, power: boolean): Promise<RoomCommandResult> {
  const body: RoomCommand = { power }
  return request<RoomCommandResult>(`/rooms/${segment(id)}/command`, 'POST', body)
}

/** Goes to every online lamp of the group (ADR-14); rejects only when no lamp took it. */
export function sendGroupCommand(id: string, command: LampCommand): Promise<GroupCommandResult> {
  return request<GroupCommandResult>(`/groups/${segment(id)}/command`, 'POST', command)
}

export function getConfig(): Promise<ConfigText> {
  return request<ConfigText>('/config')
}

/** Answers 200 with the report whether the text is valid or not. */
export function validateConfig(text: string): Promise<ConfigReport> {
  return request<ConfigReport>('/config/validate', 'POST', { text } satisfies ConfigText)
}

/** Resolves with the valid report; an invalid text rejects with `ConfigReportError`. */
export function putConfig(text: string): Promise<ConfigReport> {
  return request<ConfigReport>('/config', 'PUT', { text } satisfies ConfigText)
}

/** Rejects with `UnavailableError` (503) when the backend has no device store (fake mode). */
export function getOnboardingStatus(): Promise<OnboardingStatus> {
  return request<OnboardingStatus>('/onboarding/status')
}

/**
 * Lists the Tuya Cloud account once and stores its lights. The credentials go
 * only in this request body; the caller must not keep them anywhere else.
 */
export function importFromCloud(credentials: CloudImportRequest): Promise<CloudImportResult> {
  return request<CloudImportResult>('/onboarding/import', 'POST', credentials, IMPORT_TIMEOUT_MS)
}

/** Whether the server remembers the Tuya Cloud credentials, and for which region. */
export function getSavedCredentials(): Promise<SavedCredentialsStatus> {
  return request<SavedCredentialsStatus>('/onboarding/credentials')
}

/** The same import with the remembered credentials; `NotFoundError` (404) when there are none. */
export function importWithSavedCredentials(): Promise<CloudImportResult> {
  return request<CloudImportResult>(
    '/onboarding/import/saved',
    'POST',
    undefined,
    IMPORT_TIMEOUT_MS,
  )
}

/** Erases the remembered credentials; the lamps and their keys stay. */
export function forgetCredentials(): Promise<void> {
  return request<void>('/onboarding/credentials', 'DELETE')
}

/**
 * Stores one device with its local key (201, the device without the key and `initial_config`). A
 * stored id rejects with `ConflictError` (409). The key goes only in this body.
 */
export function createDevice(device: DeviceCreateRequest): Promise<CreatedDevice> {
  return request<CreatedDevice>('/devices', 'POST', device)
}

/**
 * Tries again to write the first config.yaml from the stored lamps, after an
 * `initial_config: "failed"`. Nothing is stored again and no file is overwritten.
 */
export function createInitialConfig(): Promise<InitialConfigResult> {
  return request<InitialConfigResult>('/onboarding/config', 'POST')
}
