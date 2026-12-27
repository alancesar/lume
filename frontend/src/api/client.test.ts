import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  IMPORT_TIMEOUT_MS,
  REQUEST_TIMEOUT_MS,
  createDevice,
  createInitialConfig,
  getConfig,
  importFromCloud,
  getOnboardingStatus,
  getState,
  putConfig,
  sendLampCommand,
  sendGroupCommand,
  sendRoomCommand,
  validateConfig,
} from './client'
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
  DeviceCreateRequest,
  GroupCommandResult,
  Lamp,
  OnboardingStatus,
  RoomCommandResult,
  State,
} from './types'
import { hang } from '../test/hang'

const lamp: Lamp = {
  id: 'ceiling',
  name: 'Teto',
  online: true,
  power: true,
  brightness: 50,
  color_temp: 25,
  color: null,
  mode: 'white',
  supports_color: true,
  supports_color_temp: true,
  last_color: null,
}
const state: State = {
  rooms: [{ id: 'living', name: 'Sala', icon: 'sofa', lamps: [lamp], groups: [] }],
}
const invalidReport: ConfigReport = {
  valid: false,
  issues: [{ path: ['rooms', 0, 'id'], message: 'bad slug', line: 2, column: 9 }],
  unassigned: ['dev-9'],
}
const tooLargeReport: ConfigReport = {
  valid: false,
  issues: [{ path: [], message: 'request body too large (max 64 KiB)', line: null, column: null }],
  unassigned: [],
}

const fetchMock = vi.fn<typeof fetch>()

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function lastCall(): { url: string; init: RequestInit | undefined } {
  const call = fetchMock.mock.calls.at(-1)
  if (!call) throw new Error('fetch was not called')
  return { url: String(call[0]), init: call[1] }
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('endpoints', () => {
  it('getState GETs /api/state and parses the JSON', async () => {
    fetchMock.mockResolvedValue(json(200, state))
    await expect(getState()).resolves.toEqual(state)
    const { url, init } = lastCall()
    expect(url).toBe('/api/state')
    expect(init?.method ?? 'GET').toBe('GET')
  })

  it('sendLampCommand POSTs only the given fields and returns the lamp', async () => {
    fetchMock.mockResolvedValue(json(200, lamp))
    await expect(sendLampCommand('ceiling', { brightness: 75 })).resolves.toEqual(lamp)
    const { url, init } = lastCall()
    expect(url).toBe('/api/lamps/ceiling/command')
    expect(init?.method).toBe('POST')
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json')
    expect(JSON.parse(String(init?.body))).toEqual({ brightness: 75 })
  })

  it('encodes ids in the path', async () => {
    fetchMock.mockResolvedValue(json(200, lamp))
    await sendLampCommand('a/b c', { power: false })
    expect(lastCall().url).toBe('/api/lamps/a%2Fb%20c/command')
  })

  it('sendGroupCommand POSTs only the given fields and returns the partial result', async () => {
    const result: GroupCommandResult = {
      group: { id: 'spots', name: 'Teto', lamps: ['ceiling', 'lamp-2'] },
      lamps: [lamp],
      skipped_offline: [],
      failed: ['lamp-2'],
    }
    fetchMock.mockResolvedValue(json(200, result))
    await expect(sendGroupCommand('spots', { brightness: 75 })).resolves.toEqual(result)
    const { url, init } = lastCall()
    expect(url).toBe('/api/groups/spots/command')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({ brightness: 75 })
  })

  it('sendRoomCommand POSTs {power} and returns the room result', async () => {
    const result: RoomCommandResult = {
      room: state.rooms[0]!,
      skipped_offline: ['lamp-2'],
      failed: [],
    }
    fetchMock.mockResolvedValue(json(200, result))
    await expect(sendRoomCommand('living', false)).resolves.toEqual(result)
    const { url, init } = lastCall()
    expect(url).toBe('/api/rooms/living/command')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({ power: false })
  })

  it('getConfig GETs /api/config and returns the text', async () => {
    fetchMock.mockResolvedValue(json(200, { text: 'rooms: []\n' }))
    await expect(getConfig()).resolves.toEqual({ text: 'rooms: []\n' })
    expect(lastCall().url).toBe('/api/config')
  })

  it('validateConfig POSTs the text and returns the report, valid or not (200)', async () => {
    fetchMock.mockResolvedValue(json(200, invalidReport))
    await expect(validateConfig('x: 1')).resolves.toEqual(invalidReport)
    const { url, init } = lastCall()
    expect(url).toBe('/api/config/validate')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({ text: 'x: 1' })
  })

  it('putConfig PUTs the text and returns the valid report', async () => {
    const ok: ConfigReport = { valid: true, issues: [], unassigned: [] }
    fetchMock.mockResolvedValue(json(200, ok))
    await expect(putConfig('rooms: []')).resolves.toEqual(ok)
    const { url, init } = lastCall()
    expect(url).toBe('/api/config')
    expect(init?.method).toBe('PUT')
    expect(JSON.parse(String(init?.body))).toEqual({ text: 'rooms: []' })
  })
})

describe('onboarding', () => {
  it('getOnboardingStatus GETs /api/onboarding/status and parses the JSON', async () => {
    const status: OnboardingStatus = { device_count: 0, has_config: false, onboarded: false }
    fetchMock.mockResolvedValue(json(200, status))
    await expect(getOnboardingStatus()).resolves.toEqual(status)
    const { url, init } = lastCall()
    expect(url).toBe('/api/onboarding/status')
    expect(init?.method ?? 'GET').toBe('GET')
  })

  it('getOnboardingStatus maps 503 (no device store) to UnavailableError', async () => {
    fetchMock.mockResolvedValue(json(503, { detail: 'device store unavailable' }))
    const error = await getOnboardingStatus().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(UnavailableError)
    expect((error as UnavailableError).detail).toBe('device store unavailable')
  })

  it('importFromCloud POSTs exactly {access_id, secret, region} as JSON', async () => {
    const result: CloudImportResult = {
      imported: [],
      updated: [],
      skipped: [],
      initial_config: 'skipped',
    }
    const body: CloudImportRequest = { access_id: 'id-1', secret: 's3cret', region: 'eu' }
    fetchMock.mockResolvedValue(json(200, result))
    await expect(importFromCloud(body)).resolves.toEqual(result)
    const { url, init } = lastCall()
    expect(url).toBe('/api/onboarding/import')
    expect(init?.method).toBe('POST')
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' })
    expect(init?.body).toBe('{"access_id":"id-1","secret":"s3cret","region":"eu"}')
  })

  it('createDevice POSTs exactly {id, name, local_key, ip, version} to /api/devices', async () => {
    const stored = {
      id: 'bf01',
      name: 'Teto',
      ip: null,
      version: '3.4',
      created_at: 'x',
      initial_config: 'created',
    }
    const body: DeviceCreateRequest = {
      id: 'bf01',
      name: 'Teto',
      local_key: 'k3y',
      ip: null,
      version: '3.4',
    }
    fetchMock.mockResolvedValue(json(201, stored))
    await expect(createDevice(body)).resolves.toEqual(stored)
    const { url, init } = lastCall()
    expect(url).toBe('/api/devices')
    expect(init?.method).toBe('POST')
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' })
    expect(init?.body).toBe(
      '{"id":"bf01","name":"Teto","local_key":"k3y","ip":null,"version":"3.4"}',
    )
  })

  it('createInitialConfig POSTs without a body to /api/onboarding/config', async () => {
    fetchMock.mockResolvedValue(json(200, { initial_config: 'created' }))
    await expect(createInitialConfig()).resolves.toEqual({ initial_config: 'created' })
    const { url, init } = lastCall()
    expect(url).toBe('/api/onboarding/config')
    expect(init?.method).toBe('POST')
    expect(init?.body).toBeUndefined()
  })

  it('createDevice maps 409 (id already stored) to ConflictError', async () => {
    fetchMock.mockResolvedValue(json(409, { detail: 'device already exists' }))
    const body: DeviceCreateRequest = {
      id: 'a',
      name: 'b',
      local_key: 'c',
      ip: null,
      version: null,
    }
    await expect(createDevice(body)).rejects.toBeInstanceOf(ConflictError)
  })
})

describe('errors', () => {
  it('422 is a ConfigReportError carrying the typed report', async () => {
    fetchMock.mockResolvedValue(json(422, invalidReport))
    const error = await putConfig('bad').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ConfigReportError)
    expect(error).toBeInstanceOf(ApiError)
    const report = (error as ConfigReportError).report
    expect(report).toEqual(invalidReport)
    expect((error as ConfigReportError).status).toBe(422)
  })

  it('422 from a command (ADR-11) is a ConfigReportError too', async () => {
    const report: ConfigReport = {
      valid: false,
      issues: [{ path: [], message: 'brightness must be a step', line: null, column: null }],
      unassigned: [],
    }
    fetchMock.mockResolvedValue(json(422, report))
    await expect(sendLampCommand('ceiling', { brightness: 33 })).rejects.toMatchObject({
      name: 'ConfigReportError',
      report,
    })
  })

  it('413 is a PayloadTooLargeError, not a ConfigReportError', async () => {
    fetchMock.mockResolvedValue(json(413, tooLargeReport))
    const error = await putConfig('x'.repeat(10)).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(PayloadTooLargeError)
    expect(error).not.toBeInstanceOf(ConfigReportError)
    expect((error as PayloadTooLargeError).report).toEqual(tooLargeReport)
    expect((error as PayloadTooLargeError).message).toBe('request body too large (max 64 KiB)')
  })

  it.each([
    [404, 'config not found', NotFoundError],
    [409, 'lamp offline', ConflictError],
    [502, 'lamp command failed', UpstreamError],
    [503, 'state store unavailable', UnavailableError],
  ] as const)('%i maps to its typed error with the detail', async (status, detail, Type) => {
    fetchMock.mockResolvedValue(json(status, { detail }))
    const error = await sendLampCommand('ceiling', { power: true }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Type)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(status)
    expect((error as ApiError).detail).toBe(detail)
    expect((error as ApiError).message).toBe(detail)
  })

  it('other statuses are a plain ApiError', async () => {
    fetchMock.mockResolvedValue(new Response('boom', { status: 500 }))
    const error = await getState().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).not.toBeInstanceOf(UpstreamError)
    expect((error as ApiError).status).toBe(500)
    expect((error as ApiError).detail).toBeNull()
  })

  it('an error body that is not JSON keeps the typed error without detail', async () => {
    fetchMock.mockResolvedValue(new Response('<html>bad gateway</html>', { status: 502 }))
    const error = await getState().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(UpstreamError)
    expect((error as ApiError).detail).toBeNull()
  })

  it('a rejected fetch is a NetworkError with the cause', async () => {
    const cause = new TypeError('Failed to fetch')
    fetchMock.mockRejectedValue(cause)
    const error = await getState().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(NetworkError)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as NetworkError).status).toBeNull()
    expect((error as NetworkError).cause).toBe(cause)
  })

  it('a 200 whose body is not JSON is an ApiError', async () => {
    fetchMock.mockResolvedValue(new Response('not json', { status: 200 }))
    await expect(getState()).rejects.toBeInstanceOf(ApiError)
  })
})

describe('timeout', () => {
  const calls: [string, () => Promise<unknown>][] = [
    ['getState', () => getState()],
    ['sendLampCommand', () => sendLampCommand('ceiling', { power: true })],
    ['sendGroupCommand', () => sendGroupCommand('spots', { power: true })],
    ['sendRoomCommand', () => sendRoomCommand('living', true)],
    ['getConfig', () => getConfig()],
    ['validateConfig', () => validateConfig('rooms: []')],
    ['putConfig', () => putConfig('rooms: []')],
    ['getOnboardingStatus', () => getOnboardingStatus()],
  ]

  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('is 10 s', () => {
    expect(REQUEST_TIMEOUT_MS).toBe(10_000)
  })

  it.each(calls)(
    '%s rejects with a TimeoutError after 10 s and aborts the fetch',
    async (_, call) => {
      fetchMock.mockImplementation((_input, init) => hang(init))
      const outcome = call().catch((e: unknown) => e)
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS)
      const error = await outcome
      expect(error).toBeInstanceOf(TimeoutError)
      expect(error).toBeInstanceOf(ApiError)
      expect(error).not.toBeInstanceOf(NetworkError)
      expect((error as TimeoutError).status).toBeNull()
      expect(lastCall().init?.signal?.aborted).toBe(true)
    },
  )

  it('times out even when fetch ignores the abort signal', async () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}))
    const outcome = getState().catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS)
    expect(await outcome).toBeInstanceOf(TimeoutError)
  })

  it('does not time out before 9 999 ms', async () => {
    let settled = false
    fetchMock.mockImplementation((_input, init) => hang(init))
    void getState().catch(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1)
    expect(settled).toBe(false)
    expect(lastCall().init?.signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toBe(true)
  })

  it('clears the timer after a success (and after a failure)', async () => {
    fetchMock.mockResolvedValueOnce(json(200, state))
    await expect(getState()).resolves.toEqual(state)
    expect(vi.getTimerCount()).toBe(0)
    fetchMock.mockResolvedValueOnce(json(500, { detail: 'boom' }))
    await expect(getState()).rejects.toBeInstanceOf(ApiError)
    expect(vi.getTimerCount()).toBe(0)
    expect(lastCall().init?.signal?.aborted).toBe(false)
  })

  it('clears the timer when the 200 body is not JSON', async () => {
    fetchMock.mockResolvedValueOnce(new Response('not json', { status: 200 }))
    await expect(getState()).rejects.toBeInstanceOf(ApiError)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('times out when the body hangs after the headers', async () => {
    const body = new ReadableStream<Uint8Array>({ start() {} }) // never closes
    fetchMock.mockResolvedValueOnce(
      new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } }),
    )
    const outcome = getState().catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS)
    expect(await outcome).toBeInstanceOf(TimeoutError)
    expect(lastCall().init?.signal?.aborted).toBe(true)
  })

  describe('the cloud import', () => {
    const importOnce = () =>
      importFromCloud({ access_id: 'id-1', secret: 's3cret', region: 'eu' }).catch(
        (e: unknown) => e,
      )

    it('is 30 s (the backend gives the cloud up to 20 s)', () => {
      expect(IMPORT_TIMEOUT_MS).toBe(30_000)
    })

    it('does not time out at 10 s nor before 29 999 ms', async () => {
      let settled = false
      fetchMock.mockImplementation((_input, init) => hang(init))
      void importOnce().then(() => {
        settled = true
      })
      await vi.advanceTimersByTimeAsync(IMPORT_TIMEOUT_MS - 1)
      expect(settled).toBe(false)
      expect(lastCall().init?.signal?.aborted).toBe(false)
    })

    it('rejects with a TimeoutError of 30 000 ms at 30 s and aborts the fetch', async () => {
      fetchMock.mockImplementation((_input, init) => hang(init))
      const outcome = importOnce()
      await vi.advanceTimersByTimeAsync(IMPORT_TIMEOUT_MS)
      const error = await outcome
      expect(error).toBeInstanceOf(TimeoutError)
      expect((error as TimeoutError).ms).toBe(IMPORT_TIMEOUT_MS)
      expect(lastCall().init?.signal?.aborted).toBe(true)
    })
  })

  it('other calls keep the 10 s TimeoutError', async () => {
    fetchMock.mockImplementation((_input, init) => hang(init))
    const outcome = getOnboardingStatus().catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS)
    expect(((await outcome) as TimeoutError).ms).toBe(REQUEST_TIMEOUT_MS)
  })

  it('a failed fetch before the timeout stays a NetworkError', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(getState()).rejects.toBeInstanceOf(NetworkError)
  })
})
