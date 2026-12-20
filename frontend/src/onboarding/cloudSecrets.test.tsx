// The Tuya Cloud Access ID and Secret live only in the cloud step's React
// state (issue #44): never in storage, history.state, the URL, cookies or the
// console, and gone once the step unmounts.

import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Onboarding } from './Onboarding'

const ID = 'access-id-7f3c9a'
const SECRET = 'secret-d41e8b62'
const CONSOLE = ['log', 'info', 'warn', 'error', 'debug'] as const

const fetchMock = vi.fn<typeof fetch>()
let spies: ReturnType<typeof vi.spyOn>[]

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
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  // Spied, not silenced away: anything logged is recorded and checked.
  spies = CONSOLE.map((method) => vi.spyOn(console, method))
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function openAndType() {
  render(<Onboarding onDone={() => {}} />)
  await userEvent.click(screen.getByRole('button', { name: /Importar da Tuya Cloud/ }))
  await userEvent.type(screen.getByLabelText('Access ID'), ID)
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
    expect((screen.getByLabelText('Access ID') as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText('Access Secret') as HTMLInputElement).value).toBe('')
    expect(document.body.innerHTML).not.toContain(ID)
    expectNoSecrets()
  })

  it('the inputs ask the browser not to autofill or remember them', async () => {
    await openAndType()
    expect(screen.getByLabelText('Access ID').getAttribute('autocomplete')).toBe('off')
    expect(screen.getByLabelText('Access Secret').getAttribute('autocomplete')).toBe('off')
  })
})
