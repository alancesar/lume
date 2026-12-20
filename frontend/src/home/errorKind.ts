// Which Home error screen a failed GET /api/state shows (see HomeError).

import { ConfigReportError, NetworkError, NotFoundError, type ApiError } from '@/api/errors'

/** network: no connection; server: 5xx (503 included), timeout and the rest;
 * missing: 404 config not found; invalid: 422 report. */
export type HomeErrorKind = 'network' | 'server' | 'missing' | 'invalid'

export function homeErrorKind(error: ApiError): HomeErrorKind {
  if (error instanceof NetworkError) return 'network'
  if (error instanceof NotFoundError) return 'missing'
  if (error instanceof ConfigReportError) return 'invalid'
  return 'server'
}

/** The network/server screens retry by themselves; 404/422 wait for config.reloaded. */
export function isTransient(kind: HomeErrorKind): boolean {
  return kind === 'network' || kind === 'server'
}
