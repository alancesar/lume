// The manual step's local key lives only in its React state (issue #44): never
// in storage, history (its state or any pushState / replaceState call), the URL,
// cookies or the console; sent once, and gone after a save or once the step
// unmounts. Same checks as cloudSecrets.test.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hang } from '../test/hang'
import { Onboarding } from './Onboarding'

const KEY = 'local-key-5e2a91c0'
const CONSOLE = ['log', 'info', 'warn', 'error', 'debug'] as const

const fetchMock = vi.fn<typeof fetch>()
let onDone: ReturnType<typeof vi.fn<() => void>>
let spies: ReturnType<typeof vi.spyOn>[]
let historySpies: ReturnType<typeof vi.spyOn>[]

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function storageText(storage: Storage): string {
  let text = ''
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)!
    text += `${key}=${storage.getItem(key)};`
  }
  return text
}

function expectNoKey() {
  const text = [
    storageText(window.localStorage),
    storageText(window.sessionStorage),
    JSON.stringify(window.history.state),
    window.location.href,
    document.cookie,
    JSON.stringify(spies.map((spy) => spy.mock.calls)),
    JSON.stringify(historySpies.map((spy) => spy.mock.calls)),
  ].join('\n')
  expect(text).not.toContain(KEY)
}

/** The browser back gesture: jsdom's history.back() would pop asynchronously. */
function popTo(state: unknown) {
  act(() => {
    window.history.replaceState(state, '')
    window.dispatchEvent(new PopStateEvent('popstate', { state }))
  })
}

beforeEach(() => {
  window.history.replaceState(null, '')
  window.localStorage.clear()
  window.sessionStorage.clear()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  onDone = vi.fn<() => void>()
  spies = CONSOLE.map((method) => vi.spyOn(console, method))
  historySpies = [vi.spyOn(window.history, 'pushState'), vi.spyOn(window.history, 'replaceState')]
  vi.spyOn(window.history, 'back').mockImplementation(() => popTo(null))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const keyField = () => screen.getByLabelText('Local key') as HTMLInputElement
const submit = () => screen.getByRole('button', { name: 'Adicionar lâmpada' })

async function openAndType() {
  render(<Onboarding onDone={onDone} />)
  await userEvent.click(screen.getByRole('button', { name: /Cadastrar manualmente/ }))
  await userEvent.type(screen.getByLabelText('Nome'), 'Teto')
  await userEvent.type(screen.getByLabelText('Device ID'), 'bf01')
  await userEvent.type(keyField(), KEY)
}

async function reopenEmpty() {
  await userEvent.click(screen.getByRole('button', { name: /Cadastrar manualmente/ }))
  expect(keyField().value).toBe('')
  expect(document.body.innerHTML).not.toContain(KEY)
}

function sentOnceInTheBody() {
  expect(fetchMock).toHaveBeenCalledTimes(1)
  const [input, init] = fetchMock.mock.calls[0]!
  expect(String(input)).toBe('/api/devices')
  expect(JSON.parse(String(init?.body))).toStrictEqual({
    id: 'bf01',
    name: 'Teto',
    local_key: KEY,
    ip: null,
    version: null,
  })
}

const STORED = {
  id: 'bf01',
  name: 'Teto',
  ip: null,
  version: null,
  created_at: 'x',
  initial_config: 'created',
}
// Never part of the API; a sentinel to prove nothing like it is rendered.
const SENTINEL = { ...STORED, local_key: 'LOCAL-KEY-SENTINEL' }
const REPORT = { valid: false, issues: [{ path: ['name'], message: 'x' }], unassigned: [] }

describe('the manual local key stays in memory', () => {
  it('after typing', async () => {
    await openAndType()
    expectNoKey()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    ['409', () => json({ detail: 'device already exists' }, 409)],
    ['422', () => json(REPORT, 422)],
    ['503', () => json({ detail: 'device store unavailable' }, 503)],
    ['500', () => json({ detail: 'x' }, 500)],
    ['network', () => Promise.reject(new TypeError('Failed to fetch'))],
  ] as [string, () => Promise<Response> | Response][])(
    'after an error (%s); sent only in that one body',
    async (_, reply) => {
      fetchMock.mockImplementation(async () => reply())
      await openAndType()
      await userEvent.click(submit())
      await vi.waitFor(() => expect(submit().getAttribute('aria-busy')).toBe('false'))
      expectNoKey()
      sentOnceInTheBody()
    },
  )

  it('after a timeout', async () => {
    fetchMock.mockImplementation((_, init) => hang(init))
    await openAndType()
    vi.useFakeTimers()
    fireEvent.click(submit())
    await act(() => vi.advanceTimersByTimeAsync(10_000))
    expect(screen.getByRole('alert')).toBeTruthy()
    expectNoKey()
    sentOnceInTheBody()
  })

  it('after a save: the form is empty and nothing shows a key', async () => {
    fetchMock.mockImplementation(async () => json(SENTINEL, 201))
    await openAndType()
    await userEvent.click(submit())
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    expect(keyField().value).toBe('')
    expect(document.body.innerHTML).not.toContain(KEY)
    expect(document.body.innerHTML).not.toContain('LOCAL-KEY-SENTINEL')
    expectNoKey()
  })

  it.each(['failed', 'exists'])('on the result screen (%s)', async (initial_config) => {
    fetchMock.mockImplementation(async () => json({ ...SENTINEL, initial_config }, 201))
    await openAndType()
    await userEvent.click(submit())
    await screen.findByRole('heading', { name: 'Lâmpada salva' })
    expect(document.body.innerHTML).not.toContain(KEY)
    expect(document.body.innerHTML).not.toContain('LOCAL-KEY-SENTINEL')
    expectNoKey()
    sentOnceInTheBody()
    popTo(null)
    await reopenEmpty()
  })

  it.each(['Voltar', 'Cancelar'])('leaving with "%s" drops it', async (button) => {
    await openAndType()
    await userEvent.click(screen.getByRole('button', { name: button }))
    await reopenEmpty()
    expectNoKey()
  })

  it.each([
    ['201: the gate still checks again', () => json(STORED, 201), 1],
    ['409: ignored', () => json({ detail: 'device already exists' }, 409), 0],
  ] as [string, () => Response, number][])(
    'the back gesture mid-save, late %s; the form comes back empty',
    async (_, reply, done) => {
      let resolve!: (response: Response) => void
      fetchMock.mockImplementation(() => new Promise<Response>((r) => (resolve = r)))
      await openAndType()
      await userEvent.click(submit())
      popTo(null)
      await act(async () => resolve(reply()))
      expect(onDone).toHaveBeenCalledTimes(done)
      for (const spy of spies) expect(spy).not.toHaveBeenCalled()
      await reopenEmpty()
      expectNoKey()
      expect(fetchMock).toHaveBeenCalledTimes(1)
    },
  )
})
