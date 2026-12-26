import type { ConfigReport } from './types'

/** Any failed call to /api. `status` is null when no response arrived. */
export class ApiError extends Error {
  override name = 'ApiError'
  constructor(
    message: string,
    readonly status: number | null,
    /** The `detail` of a `{"detail": ...}` body, when the server sent one. */
    readonly detail: string | null = null,
    options?: ErrorOptions,
  ) {
    super(message, options)
  }
}

/** fetch itself failed (backend down, network gone); there is no response. */
export class NetworkError extends ApiError {
  override name = 'NetworkError'
  constructor(cause: unknown) {
    super('network error', null, null, { cause })
  }
}

/** No answer within the client timeout (the fetch was aborted); there is no response. */
export class TimeoutError extends ApiError {
  override name = 'TimeoutError'
  constructor(readonly ms: number) {
    super(`no response within ${ms} ms`, null)
  }
}

/** 404: no config file yet, or an unknown lamp/room id. */
export class NotFoundError extends ApiError {
  override name = 'NotFoundError'
}

/** 409: lamp or room offline, room without (online) lamps. */
export class ConflictError extends ApiError {
  override name = 'ConflictError'
}

/** 502: the driver (or the cloud) failed. */
export class UpstreamError extends ApiError {
  override name = 'UpstreamError'
}

/** 503: the needed store or client is missing, unusable or busy; `detail` says which. */
export class UnavailableError extends ApiError {
  override name = 'UnavailableError'
}

/** 422: the single error shape of /api (ADR-11). */
export class ConfigReportError extends ApiError {
  override name = 'ConfigReportError'
  constructor(readonly report: ConfigReport) {
    super(report.issues[0]?.message ?? 'invalid request', 422)
  }
}

/** 413: the config body is over the backend limit (64 KiB). */
export class PayloadTooLargeError extends ApiError {
  override name = 'PayloadTooLargeError'
  constructor(readonly report: ConfigReport | null) {
    super(report?.issues[0]?.message ?? 'request body too large', 413)
  }
}
