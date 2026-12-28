// In the browser, the Tuya Cloud Access ID and Secret live only in the cloud step's
// React state (issue #44), also when the server is asked to remember them: never in storage, history (its state or any pushState /
// replaceState call), the URL, cookies or the console, and gone once the step
// unmounts, including after a successful import.

import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Onboarding } from './Onboarding'

const ID = 'access-id-7f3c9a'
const SECRET = 'secret-d41e8b62'
const CONSOLE = ['log', 'info', 'warn', 'error', 'debug'] as const

const fetchMock = vi.fn<typeof fetch>()
let spies: ReturnType<typeof vi.spyOn>[]
let historySpies: ReturnType<typeof vi.spyOn>[]

function json(body: unknown, status = 200): Response {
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

/** Every client-side place a secret could linger. */
function persisted(): string {
  return [
    storageText(window.localStorage),
    storageText(window.sessionStorage),
    JSON.stringify(window.history.state),
    window.location.href,
    document.cookie,
    JSON.stringify(spies.map((spy) => spy.mock.calls)),
    // Every entry ever written, not only the current one.
    JSON.stringify(historySpies.map((spy) => spy.mock.calls)),
  ].join('\n')
}

function expectNoSecrets() {
  const text = persisted()
  expect(text).not.toContain(ID)
  expect(text).not.toContain(SECRET)
}

beforeEach(() => {
  window.history.replaceState(null, '')
  window.localStorage.clear()
  window.sessionStorage.clear()
  fetchMock.mockReset()
  // Nothing remembered; answered outside fetchMock, which counts what the form sends.
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    String(input) === '/api/onboarding/credentials'
      ? Promise.resolve(json({ saved: false, region: null }))
      : fetchMock(input, init),
  )
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  // Spied, not silenced away: anything logged is recorded and checked.
  spies = CONSOLE.map((method) => vi.spyOn(console, method))
  historySpies = [vi.spyOn(window.history, 'pushState'), vi.spyOn(window.history, 'replaceState')]
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** The browser back gesture: jsdom's history.back() would pop asynchronously. */
function popTo(state: unknown) {
  act(() => {
    window.history.replaceState(state, '')
    window.dispatchEvent(new PopStateEvent('popstate', { state }))
  })
}

function deferred() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((r) => (resolve = r))
  return { promise, resolve }
}

const device = (id: string) => ({
  id,
  name: `Lâmpada ${id}`,
  ip: null,
  version: null,
  created_at: '2026-12-20T10:00:00Z',
  // Never part of the API; a sentinel to prove nothing like it is rendered.
  local_key: 'LOCAL-KEY-SENTINEL',
})

const emptyFields = async () => {
  expect(((await screen.findByLabelText('Access ID')) as HTMLInputElement).value).toBe('')
  expect((screen.getByLabelText('Access Secret') as HTMLInputElement).value).toBe('')
  expect((screen.getByLabelText('Região') as HTMLSelectElement).value).toBe('')
}

async function openAndType() {
  render(<Onboarding onDone={() => {}} />)
  await userEvent.click(screen.getByRole('button', { name: /Importar da Tuya Cloud/ }))
  await userEvent.type(await screen.findByLabelText('Access ID'), ID)
  await userEvent.type(screen.getByLabelText('Access Secret'), SECRET)
  await userEvent.selectOptions(screen.getByLabelText('Região'), 'sg')
}

describe('cloud credentials stay in memory', () => {
  it('after typing', async () => {
    await openAndType()
    expectNoSecrets()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    [
      '422 refused',
      () =>
        json(
          {
            valid: false,
            issues: [{ path: [], message: 'x', line: null, column: null }],
            unassigned: [],
          },
          422,
        ),
    ],
    ['502', () => json({ detail: 'tuya cloud request failed' }, 502)],
    ['network', () => Promise.reject(new TypeError('Failed to fetch'))],
  ] as [string, () => Promise<Response> | Response][])(
    'after an error (%s); sent only in that one body',
    async (_, reply) => {
      fetchMock.mockImplementation(async () => reply())
      await openAndType()
      await userEvent.click(screen.getByRole('button', { name: 'Importar lâmpadas' }))
      await screen.findByRole('alert')
      expectNoSecrets()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const [input, init] = fetchMock.mock.calls[0]!
      expect(String(input)).toBe('/api/onboarding/import')
      expect(JSON.parse(String(init?.body))).toStrictEqual({
        access_id: ID,
        secret: SECRET,
        region: 'sg',
      })
    },
  )

  it('asking the server to remember them keeps nothing in the browser', async () => {
    fetchMock.mockImplementation(async () =>
      json({ imported: [device('bf01')], updated: [], skipped: [], initial_config: 'created' }),
    )
    await openAndType()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Lembrar credenciais' }))
    expectNoSecrets()
    await userEvent.click(screen.getByRole('button', { name: 'Importar lâmpadas' }))
    await screen.findByRole('heading', { level: 2, name: '1 lâmpada importada' })
    expect(document.body.innerHTML).not.toContain(ID)
    expect(document.body.innerHTML).not.toContain(SECRET)
    expectNoSecrets()
  })

  it('leaving the step clears them: coming back shows an empty form', async () => {
    vi.spyOn(window.history, 'back').mockImplementation(() =>
      act(() => {
        window.history.replaceState(null, '')
        window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
      }),
    )
    await openAndType()
    await userEvent.click(screen.getByRole('button', { name: 'Voltar' }))
    await userEvent.click(screen.getByRole('button', { name: /Importar da Tuya Cloud/ }))
    expect(((await screen.findByLabelText('Access ID')) as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText('Access Secret') as HTMLInputElement).value).toBe('')
    expect(document.body.innerHTML).not.toContain(ID)
    expectNoSecrets()
  })

  it('the inputs ask the browser not to autofill or remember them', async () => {
    await openAndType()
    expect(screen.getByLabelText('Access ID').getAttribute('autocomplete')).toBe('off')
    expect(screen.getByLabelText('Access Secret').getAttribute('autocomplete')).toBe('off')
  })

  it('the back gesture during an import: the late reply changes nothing, the form comes back empty', async () => {
    const reply = deferred()
    fetchMock.mockImplementation(() => reply.promise)
    await openAndType()
    await userEvent.click(screen.getByRole('button', { name: 'Importar lâmpadas' }))
    expect(screen.getByRole('button', { name: 'Importando lâmpadas…' })).toBeTruthy()

    popTo(null)
    expect(screen.getByRole('heading', { name: 'Vamos encontrar suas lâmpadas' })).toBeTruthy()
    await act(async () => {
      reply.resolve(
        json({ imported: [device('bf01')], updated: [], skipped: [], initial_config: 'created' }),
      )
      await reply.promise
    })
    expect(screen.getByRole('heading', { name: 'Vamos encontrar suas lâmpadas' })).toBeTruthy()
    expect(screen.queryByText('1 lâmpada importada')).toBeNull()
    for (const spy of spies) expect(spy).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: /Importar da Tuya Cloud/ }))
    await emptyFields()
    expect(screen.getByRole('button', { name: 'Importar lâmpadas' })).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expectNoSecrets()
  })

  it('after a successful import: the result shows no secret nor local key', async () => {
    fetchMock.mockImplementation(async () =>
      json({
        imported: [device('bf01'), device('bf02')],
        updated: [],
        skipped: [],
        initial_config: 'created',
      }),
    )
    await openAndType()
    await userEvent.click(screen.getByRole('button', { name: 'Importar lâmpadas' }))
    await screen.findByRole('heading', { level: 2, name: '2 lâmpadas importadas' })
    expect(document.body.innerHTML).not.toContain(ID)
    expect(document.body.innerHTML).not.toContain(SECRET)
    expect(document.body.innerHTML).not.toContain('LOCAL-KEY-SENTINEL')
    expectNoSecrets()
  })

  it('the result hand-off to the manual step drops them; coming back shows an empty form', async () => {
    fetchMock.mockImplementation(async () =>
      json({
        imported: [],
        updated: [],
        skipped: [{ id: 't1', name: 'Tomada', reason: 'not_a_light' }],
        initial_config: 'skipped',
      }),
    )
    vi.spyOn(window.history, 'back').mockImplementation(() => popTo(null))
    await openAndType()
    await userEvent.click(screen.getByRole('button', { name: 'Importar lâmpadas' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Cadastrar manualmente' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Cadastro manual' })).toBeTruthy()
    expect(document.body.innerHTML).not.toContain(ID)
    expect(document.body.innerHTML).not.toContain(SECRET)
    expectNoSecrets()

    await userEvent.click(screen.getByRole('button', { name: 'Voltar' }))
    await userEvent.click(screen.getByRole('button', { name: /Importar da Tuya Cloud/ }))
    await emptyFields()
    expectNoSecrets()
  })
})
