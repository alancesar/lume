// The onboarding gate in App: GET /api/onboarding/status decides between the
// Home (onboarded, or 503 without a device store) and onboarding (pending).

import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App'
import type { OnboardingStatus, State } from '../api/types'
import { FakeEventSource } from '../test/FakeEventSource'
import { hang } from '../test/hang'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

type Reply = (init?: RequestInit) => Response | Promise<Response>

const PENDING: OnboardingStatus = { device_count: 0, has_config: false, onboarded: false }
const ONBOARDED: OnboardingStatus = { device_count: 1, has_config: true, onboarded: true }
const STATE: State = { rooms: [{ id: 'casa', name: 'Sala', icon: null, lamps: [], groups: [] }] }
const NOW = new Date(2026, 11, 19, 10)

const WELCOME = 'Vamos encontrar suas lâmpadas'
const ERROR_TITLE = 'Não foi possível verificar a instalação'
const ERROR_BODY = 'Sem conexão com o Smarthouse. Confira a rede e tente de novo.'

const NO_CONFIG: OnboardingStatus = { device_count: 1, has_config: false, onboarded: false }

let statusReplies: Reply[]
let deviceConfig: string
let configReply: Reply
let desktop: boolean
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>

/** Replies in order; the last one repeats. */
function replyStatus(...replies: Reply[]) {
  statusReplies = replies
}

function statusCalls(): number {
  return fetchMock.mock.calls.filter(([input]) => String(input) === '/api/onboarding/status').length
}

function stateCalls(): number {
  return fetchMock.mock.calls.filter(([input]) => String(input) === '/api/state').length
}

const networkDown: Reply = () => Promise.reject(new TypeError('Failed to fetch'))

beforeEach(() => {
  statusReplies = [() => json(ONBOARDED)]
  deviceConfig = 'created'
  configReply = () => json({ initial_config: 'created' })
  desktop = false
  window.history.replaceState(null, '')
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(min-width: 1024px)' && desktop,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  FakeEventSource.instances = []
  vi.stubGlobal('EventSource', FakeEventSource)
  fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input)
    if (url === '/api/onboarding/status') {
      const reply = statusReplies.length > 1 ? statusReplies.shift()! : statusReplies[0]!
      return reply(init)
    }
    if (url === '/api/state') return json(STATE)
    if (url === '/api/devices') {
      const stored = { id: 'bf01', name: 'Teto', ip: null, version: null, created_at: 'x' }
      return json({ ...stored, initial_config: deviceConfig }, 201)
    }
    if (url === '/api/onboarding/config') return configReply(init)
    if (url === '/api/onboarding/import') {
      return json({ imported: [], updated: [], skipped: [], initial_config: 'created' })
    }
    throw new Error(`unexpected request ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function renderApp() {
  render(<App now={() => NOW} />)
}

describe('onboarding gate', () => {
  it('pending: shows the welcome screen and never loads the Home', async () => {
    replyStatus(() => json(PENDING))
    renderApp()
    expect(await screen.findByRole('heading', { name: WELCOME })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Casa' })).toBeNull()
    expect(stateCalls()).toBe(0)
    expect(FakeEventSource.instances).toHaveLength(0)
  })

  it('pending: a welcome choice opens its step inside the app', async () => {
    replyStatus(() => json(PENDING))
    renderApp()
    await userEvent.click(await screen.findByRole('button', { name: /Importar da Tuya Cloud/ }))
    expect(screen.getByRole('button', { name: 'Importar lâmpadas' })).toBeTruthy()
    expect(statusCalls()).toBe(1)
  })

  it('after an import, "Ir para a casa" checks the status again and shows the Home', async () => {
    replyStatus(
      () => json(PENDING),
      () => json(ONBOARDED),
    )
    renderApp()
    await userEvent.click(await screen.findByRole('button', { name: /Importar da Tuya Cloud/ }))
    await userEvent.type(screen.getByLabelText('Access ID'), 'id')
    await userEvent.type(screen.getByLabelText('Access Secret'), 'secret')
    await userEvent.selectOptions(screen.getByLabelText('Região'), 'us')
    await userEvent.click(screen.getByRole('button', { name: 'Importar lâmpadas' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Ir para a casa' }))
    expect(await screen.findByRole('heading', { name: 'Casa' })).toBeTruthy()
    expect(statusCalls()).toBe(2)
  })

  it('after a manual lamp is stored (201), the status is checked again and the Home shows', async () => {
    replyStatus(
      () => json(PENDING),
      () => json(ONBOARDED),
    )
    renderApp()
    await userEvent.click(await screen.findByRole('button', { name: /Cadastrar manualmente/ }))
    await userEvent.type(screen.getByLabelText('Nome'), 'Teto')
    await userEvent.type(screen.getByLabelText('Device ID'), 'bf01')
    await userEvent.type(screen.getByLabelText('Local key'), 'k3y')
    await userEvent.click(screen.getByRole('button', { name: 'Adicionar lâmpada' }))
    expect(await screen.findByRole('heading', { name: 'Casa' })).toBeTruthy()
    expect(statusCalls()).toBe(2)
  })

  it('onboarded: shows the Home', async () => {
    renderApp()
    expect(await screen.findByRole('heading', { name: 'Casa' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: WELCOME })).toBeNull()
    expect(statusCalls()).toBe(1)
  })

  it('503 (fake mode, no device store): shows the Home', async () => {
    replyStatus(() => json({ detail: 'device store unavailable' }, 503))
    renderApp()
    expect(await screen.findByRole('heading', { name: 'Casa' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows the Home skeleton while the status loads', async () => {
    replyStatus(hang)
    renderApp()
    const main = await screen.findByRole('main', { name: 'Carregando a casa' })
    expect(main.getAttribute('aria-busy')).toBe('true')
    expect(screen.queryByRole('heading', { name: WELCOME })).toBeNull()
    expect(stateCalls()).toBe(0)
  })

  it.each([
    ['network', networkDown],
    ['500', () => json({ detail: 'boom' }, 500)],
    ['404', () => json({ detail: 'Not Found' }, 404)],
  ] as [string, Reply][])('%s: shows the error screen', async (_, reply) => {
    replyStatus(reply)
    renderApp()
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByRole('heading', { level: 1, name: ERROR_TITLE })).toBeTruthy()
    expect(within(alert).getByText(ERROR_BODY)).toBeTruthy()
    expect(screen.getByText('Smarthouse')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Casa' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Configuração' })).toBeNull()
    expect(stateCalls()).toBe(0)
  })

  it('timeout: shows the error screen after the client timeout', async () => {
    vi.useFakeTimers()
    replyStatus(hang)
    renderApp()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(screen.getByRole('heading', { name: ERROR_TITLE })).toBeTruthy()
  })

  it('"Tentar de novo" checks again and lands on the Home', async () => {
    replyStatus(networkDown, () => json(ONBOARDED))
    renderApp()
    await screen.findByRole('alert')
    await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByRole('heading', { name: 'Casa' })).toBeTruthy()
    expect(statusCalls()).toBe(2)
  })

  it('"Tentar de novo" checks again and lands on the welcome screen', async () => {
    replyStatus(
      () => json({ detail: 'boom' }, 500),
      () => json(PENDING),
    )
    renderApp()
    await screen.findByRole('alert')
    await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByRole('heading', { name: WELCOME })).toBeTruthy()
  })

  it('"Tentar de novo" is busy while the check runs and ignores clicks', async () => {
    replyStatus(networkDown, hang)
    renderApp()
    await screen.findByRole('alert')
    const button = screen.getByRole('button', { name: 'Tentar de novo' })
    await userEvent.click(button)
    expect(button.getAttribute('aria-busy')).toBe('true')
    await userEvent.click(button)
    expect(statusCalls()).toBe(2)
  })

  it('mobile: the error screen header is the brand name with 12 px on top (Paper)', async () => {
    replyStatus(networkDown)
    renderApp()
    await screen.findByRole('alert')
    const header = screen.getByRole('banner')
    expect(within(header).getByText('Smarthouse')).toBeTruthy()
    expect(header.className).toMatch(/\bpt-3\b/)
  })

  it('desktop: the error screen has a top bar with the brand only', async () => {
    desktop = true
    replyStatus(networkDown)
    renderApp()
    await screen.findByRole('alert')
    const banner = screen.getByRole('banner')
    expect(within(banner).getByText('Smarthouse')).toBeTruthy()
    expect(screen.queryByRole('navigation')).toBeNull()
  })
})

// The config step of an import or manual add failed and its screen is gone.
describe('lamps stored without a config.yaml', () => {
  const configCalls = () =>
    fetchMock.mock.calls.filter(([input]) => String(input) === '/api/onboarding/config').length

  it.each(['created', 'exists'])(
    'opening the app writes it (%s) and shows the Home',
    async (is) => {
      replyStatus(() => json(NO_CONFIG))
      configReply = () => json({ initial_config: is })
      renderApp()
      expect(await screen.findByRole('heading', { name: 'Casa' })).toBeTruthy()
      expect([statusCalls(), configCalls()]).toEqual([1, 1])
    },
  )

  it.each(['failed', 'skipped'])('still not possible (%s): onboarding, tried once', async (is) => {
    replyStatus(() => json(NO_CONFIG))
    configReply = () => json({ initial_config: is })
    renderApp()
    expect(await screen.findByRole('heading', { name: WELCOME })).toBeTruthy()
    expect(configCalls()).toBe(1)
    expect(stateCalls()).toBe(0)
  })

  it('no answer: the error screen, whose "Tentar de novo" checks everything again', async () => {
    replyStatus(() => json(NO_CONFIG))
    configReply = networkDown
    renderApp()
    expect(await screen.findByRole('heading', { name: ERROR_TITLE })).toBeTruthy()
    configReply = () => json({ initial_config: 'created' })
    await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByRole('heading', { name: 'Casa' })).toBeTruthy()
    expect([statusCalls(), configCalls()]).toEqual([2, 2])
  })

  it.each([
    ['no lamp', PENDING],
    ['onboarded', ONBOARDED],
    ['a config but no lamp', { device_count: 0, has_config: true, onboarded: false }],
  ])('%s: never asks for the config', async (_, status) => {
    replyStatus(() => json(status))
    renderApp()
    await screen.findByRole('heading', { name: status.onboarded ? 'Casa' : WELCOME })
    expect(configCalls()).toBe(0)
  })

  it.each([
    ['failed', NO_CONFIG, 1],
    ['exists', ONBOARDED, 0],
  ] as const)(
    'the back gesture on the manual result (%s) checks again and shows the Home',
    async (config, status, calls) => {
      replyStatus(
        () => json(PENDING),
        () => json(status),
      )
      deviceConfig = config
      renderApp()
      await userEvent.click(await screen.findByRole('button', { name: /Cadastrar manualmente/ }))
      await userEvent.type(screen.getByLabelText('Nome'), 'Teto')
      await userEvent.type(screen.getByLabelText('Device ID'), 'bf01')
      await userEvent.type(screen.getByLabelText('Local key'), 'k')
      await userEvent.click(screen.getByRole('button', { name: 'Adicionar lâmpada' }))
      await screen.findByRole('heading', { name: 'Lâmpada salva' })
      expect(statusCalls()).toBe(1)
      act(() => {
        window.history.replaceState(null, '')
        window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
      })
      expect(await screen.findByRole('heading', { name: 'Casa' })).toBeTruthy()
      expect([statusCalls(), configCalls()]).toEqual([2, calls])
    },
  )
})
