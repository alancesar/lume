import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import type { Lamp, Room, RoomCommandResult, State } from './api/types'
import { FakeEventSource } from './test/FakeEventSource'
import { hang } from './test/hang'

// These tests wait through the real 250 ms command debounce plus a render; under
// a loaded machine (full `make check`) that overran the 1 s default and flaked.
// Only the ceiling grows: waits still poll every 50 ms and resolve as soon as
// the assertion holds.
configure({ asyncUtilTimeout: 3000 })

function lamp(id: string, name: string, patch: Partial<Lamp> = {}): Lamp {
  return {
    id,
    name,
    online: true,
    power: false,
    brightness: 50,
    color_temp: 50,
    color: null,
    mode: 'white',
    supports_color: true,
    last_color: null,
    ...patch,
  }
}

function makeState(): State {
  return {
    rooms: [
      {
        id: 'sala',
        name: 'Sala',
        icon: 'sofa',
        groups: [],
        lamps: [
          lamp('teto', 'Teto', { power: true, brightness: 75 }),
          lamp('abajur', 'Abajur'),
          lamp('canto', 'Canto', { online: false }),
        ],
      },
      {
        id: 'quarto',
        name: 'Quarto',
        icon: null,
        groups: [],
        lamps: [
          lamp('cabeceira', 'Cabeceira'),
          // Offline but reported on: must be ignored by the room button and the counts.
          lamp('luminaria', 'Luminária', { online: false, power: true, brightness: 100 }),
        ],
      },
      { id: 'escritorio', name: 'Escritório', icon: null, lamps: [], groups: [] },
      {
        id: 'varanda',
        name: 'Varanda',
        icon: null,
        groups: [],
        lamps: [lamp('externa', 'Externa', { online: false })],
      },
    ],
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

type Reply = (init?: RequestInit) => Response | Promise<Response>

let state: State
/** Overrides GET /api/state while set (errors, hangs). */
let stateReply: Reply | null
let commandReplies: Reply[]
let lampReplies: Reply[]
let desktop: boolean
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>
let configText: string

function commandCalls(): { url: string; body: unknown }[] {
  return fetchMock.mock.calls
    .filter(([input]) => String(input).endsWith('/command'))
    .map(([input, init]) => ({ url: String(input), body: JSON.parse(String(init?.body)) }))
}

function stateCalls(): number {
  return fetchMock.mock.calls.filter(([input]) => String(input) === '/api/state').length
}

/** The onboarding gate settles first; this waits until the Home asked for the state. */
async function homeMounted() {
  await waitFor(() => expect(stateCalls()).toBe(1))
}

function result(room: Room, patch: Partial<RoomCommandResult> = {}): RoomCommandResult {
  return { room, skipped_offline: [], failed: [], ...patch }
}

function sourceOf(): FakeEventSource {
  const source = FakeEventSource.instances.at(-1)
  if (!source) throw new Error('no EventSource created')
  return source
}

const NOW = new Date(2026, 11, 19, 10)

async function renderHome() {
  render(<App now={() => NOW} />)
  await screen.findByRole('heading', { name: 'Casa' })
  return { user: userEvent.setup() }
}

function roomRegion(name: string): HTMLElement {
  return screen.getByRole('region', { name })
}

function roomButton(name: string): HTMLElement {
  return within(roomRegion(name)).getByRole('button', { name: /^(Apagar|Acender) / })
}

function lampRow(name: string): HTMLElement {
  return screen.getByRole('button', { name: new RegExp(`^${name}\\b`) })
}

beforeEach(() => {
  state = makeState()
  stateReply = null
  commandReplies = []
  lampReplies = []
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
  configText = 'rooms:\n  - id: sala\n    name: Sala\n'
  fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input)
    if (url === '/api/state') return stateReply ? stateReply(init) : json(state)
    if (url === '/api/config' && (init?.method ?? 'GET') === 'GET')
      return json({ text: configText })
    if (url === '/api/config/validate') return json({ valid: true, issues: [], unassigned: [] })
    if (/^\/api\/lamps\/[^/]+\/command$/.test(url)) {
      const reply = lampReplies.shift()
      if (!reply) throw new Error(`unexpected command ${url}`)
      return reply(init)
    }
    if (/^\/api\/rooms\/[^/]+\/command$/.test(url)) {
      const reply = commandReplies.shift()
      if (!reply) throw new Error(`unexpected command ${url}`)
      return reply(init)
    }
    throw new Error(`unexpected request ${url}`)
  })
  // The onboarding gate (onboarding/gate.test.tsx) answers "onboarded" outside
  // fetchMock, so these Home tests and their call counts stay as they were.
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    String(input) === '/api/onboarding/status'
      ? Promise.resolve(json({ device_count: 1, has_config: true, onboarded: true }))
      : fetchMock(input, init),
  )
})

afterEach(() => {
  act(() => {
    toast.dismiss()
  })
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Home rendering', () => {
  it('shows the date, the title and the house summary', async () => {
    await renderHome()
    expect(screen.getByText('Sábado, 19 de dezembro')).toBeTruthy()
    expect(screen.getByText('1 de 6 lâmpadas acesas · 3 offline')).toBeTruthy()
  })

  it('renders every room with its summary, in order', async () => {
    await renderHome()
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    expect(headings).toEqual(['Sala', 'Quarto', 'Escritório', 'Varanda'])
    expect(within(roomRegion('Sala')).getByText('1 de 3 acesas · 1 offline')).toBeTruthy()
    expect(within(roomRegion('Quarto')).getByText('Todas apagadas · 1 offline')).toBeTruthy()
    expect(within(roomRegion('Escritório')).getByText('Sem lâmpadas')).toBeTruthy()
    expect(within(roomRegion('Varanda')).getByText('Todas offline')).toBeTruthy()
  })

  it('shows the step name, "Apagada" or "Offline" per lamp', async () => {
    await renderHome()
    expect(within(lampRow('Teto')).getByText('Leitura')).toBeTruthy()
    expect(within(lampRow('Abajur')).getByText('Apagada')).toBeTruthy()
    expect(within(lampRow('Canto')).getByText('Offline')).toBeTruthy()
    expect(within(lampRow('Luminária')).getByText('Offline')).toBeTruthy()
  })

  it('shows the empty-room row', async () => {
    await renderHome()
    expect(
      within(roomRegion('Escritório')).getByText('Nenhuma lâmpada neste cômodo ainda.'),
    ).toBeTruthy()
  })

  it('never renders a brightness number or percentage', async () => {
    await renderHome()
    const text = document.body.textContent ?? ''
    expect(text).not.toMatch(/%/)
    expect(text).not.toMatch(/\b(75|100|50)\b/)
  })

  it('shows the empty lamp panel', async () => {
    await renderHome()
    expect(screen.getByText('Escolha uma lâmpada')).toBeTruthy()
    expect(screen.getByText('Brilho e temperatura aparecem aqui.')).toBeTruthy()
  })

  it('renders something minimal while the state loads, and on a load error', async () => {
    fetchMock.mockImplementation(async () => json({ detail: 'config not found' }, 404))
    render(<App now={() => NOW} />)
    expect(await screen.findByRole('alert')).toBeTruthy()
  })
})

describe('room button', () => {
  it('turns everything off when an online lamp is on', async () => {
    commandReplies.push(() => json(result(state.rooms[0]!)))
    const { user } = await renderHome()
    const button = roomButton('Sala')
    expect(button.getAttribute('aria-label')).toBe('Apagar Sala')
    expect(button.getAttribute('aria-pressed')).toBe('true')
    await user.click(button)
    expect(commandCalls()).toEqual([{ url: '/api/rooms/sala/command', body: { power: false } }])
  })

  it('turns everything on when only an offline lamp is on (offline is ignored)', async () => {
    commandReplies.push(() => json(result(state.rooms[1]!)))
    const { user } = await renderHome()
    const button = roomButton('Quarto')
    expect(button.getAttribute('aria-label')).toBe('Acender Quarto')
    expect(button.getAttribute('aria-pressed')).toBe('false')
    await user.click(button)
    expect(commandCalls()).toEqual([{ url: '/api/rooms/quarto/command', body: { power: true } }])
  })

  it('is disabled without lamps and with every lamp offline', async () => {
    const { user } = await renderHome()
    for (const name of ['Escritório', 'Varanda']) {
      const button = roomButton(name) as HTMLButtonElement
      expect(button.disabled).toBe(true)
      expect(button.getAttribute('aria-pressed')).toBe('false')
      await user.click(button)
    }
    expect(commandCalls()).toEqual([])
  })

  it('ignores clicks while a command is in flight and is aria-busy', async () => {
    let release: (response: Response) => void = () => {}
    commandReplies.push(() => new Promise<Response>((resolve) => (release = resolve)))
    const { user } = await renderHome()
    const button = roomButton('Sala')
    await user.click(button)
    await user.click(button)
    expect(commandCalls()).toHaveLength(1)
    expect(button.getAttribute('aria-busy')).toBe('true')
    const off = {
      ...state.rooms[0]!,
      lamps: state.rooms[0]!.lamps.map((l) => ({ ...l, power: false })),
    }
    await act(async () => release(json(result(off))))
    await waitFor(() => expect(roomButton('Sala').getAttribute('aria-busy')).toBe('false'))
  })

  it('applies the room returned by the command', async () => {
    const off = {
      ...state.rooms[0]!,
      lamps: state.rooms[0]!.lamps.map((l) => ({ ...l, power: false })),
    }
    commandReplies.push(() => json(result(off, { skipped_offline: ['canto'] })))
    const { user } = await renderHome()
    await user.click(roomButton('Sala'))
    await waitFor(() => expect(roomButton('Sala').getAttribute('aria-pressed')).toBe('false'))
    expect(within(roomRegion('Sala')).getByText('Todas apagadas · 1 offline')).toBeTruthy()
    expect(roomButton('Sala').getAttribute('aria-label')).toBe('Acender Sala')
    // skipped_offline alone is not an error.
    expect(screen.queryByRole('status')).toBeNull()
  })
})

describe('room command toasts', () => {
  it('one failed lamp: names it and retries the same power', async () => {
    commandReplies.push(() => json(result(state.rooms[0]!, { failed: ['teto'] })))
    commandReplies.push(() => json(result(state.rooms[0]!)))
    const { user } = await renderHome()
    await user.click(roomButton('Sala'))
    const toastEl = await screen.findByRole('status')
    expect(within(toastEl).getByText('Teto não apagou')).toBeTruthy()
    expect(within(toastEl).getByText('Sala: as outras lâmpadas responderam.')).toBeTruthy()
    await user.click(within(toastEl).getByRole('button', { name: 'Tentar de novo' }))
    await waitFor(() => expect(commandCalls()).toHaveLength(2))
    expect(commandCalls()[1]).toEqual({ url: '/api/rooms/sala/command', body: { power: false } })
  })

  it('several failed lamps: counts them (turning on)', async () => {
    state.rooms[0]!.lamps[0]!.power = false
    state.rooms[0]!.lamps[2]!.online = true
    commandReplies.push(() => json(result(state.rooms[0]!, { failed: ['teto', 'abajur'] })))
    const { user } = await renderHome()
    await user.click(roomButton('Sala'))
    const toastEl = await screen.findByRole('status')
    expect(within(toastEl).getByText('2 lâmpadas não acenderam')).toBeTruthy()
    expect(within(toastEl).getByText('Sala: as outras lâmpadas responderam.')).toBeTruthy()
    expect(commandCalls()[0]!.body).toEqual({ power: true })
  })

  it('one failed lamp turning on says "não acendeu"', async () => {
    commandReplies.push(() => json(result(state.rooms[1]!, { failed: ['cabeceira'] })))
    const { user } = await renderHome()
    await user.click(roomButton('Quarto'))
    expect(await screen.findByText('Cabeceira não acendeu')).toBeTruthy()
  })

  it('several failed lamps turning off says "não apagaram"', async () => {
    state.rooms[0]!.lamps[2]!.online = true
    commandReplies.push(() => json(result(state.rooms[0]!, { failed: ['teto', 'canto'] })))
    const { user } = await renderHome()
    await user.click(roomButton('Sala'))
    expect(await screen.findByText('2 lâmpadas não apagaram')).toBeTruthy()
  })

  it('502: room did not answer, retry, and refetch', async () => {
    commandReplies.push(() => json({ detail: 'room command failed' }, 502))
    commandReplies.push(() => json(result(state.rooms[0]!)))
    const { user } = await renderHome()
    const before = stateCalls()
    await user.click(roomButton('Sala'))
    const toastEl = await screen.findByRole('status')
    expect(within(toastEl).getByText('Sala não respondeu')).toBeTruthy()
    expect(within(toastEl).getByText('Nenhuma lâmpada mudou de estado.')).toBeTruthy()
    await waitFor(() => expect(stateCalls()).toBe(before + 1))
    await user.click(within(toastEl).getByRole('button', { name: 'Tentar de novo' }))
    await waitFor(() => expect(commandCalls()).toHaveLength(2))
    expect(commandCalls()[1]!.body).toEqual({ power: false })
  })

  it('network error: "Sem conexão com o Smarthouse", nothing changed, retry', async () => {
    commandReplies.push(() => Promise.reject(new TypeError('Failed to fetch')))
    commandReplies.push(() => json(result(state.rooms[0]!)))
    const { user } = await renderHome()
    await user.click(roomButton('Sala'))
    const toastEl = await screen.findByRole('status')
    expect(within(toastEl).getByText('Sem conexão com o Smarthouse')).toBeTruthy()
    expect(within(toastEl).getByText('Nenhuma lâmpada mudou de estado.')).toBeTruthy()
    expect(within(toastEl).queryByText('Sala não respondeu')).toBeNull()
    await user.click(within(toastEl).getByRole('button', { name: 'Tentar de novo' }))
    await waitFor(() => expect(commandCalls()).toHaveLength(2))
  })

  it('timeout (10 s): "{room} não respondeu", not "Sem conexão"', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    commandReplies.push((init) => hang(init))
    render(<App now={() => NOW} />)
    await screen.findByRole('heading', { name: 'Casa' })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    await user.click(roomButton('Sala'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    const toastEl = await screen.findByRole('status')
    expect(within(toastEl).getByText('Sala não respondeu')).toBeTruthy()
    expect(within(toastEl).getByText('Nenhuma lâmpada mudou de estado.')).toBeTruthy()
    expect(within(toastEl).getByRole('button', { name: 'Tentar de novo' })).toBeTruthy()
    expect(within(toastEl).queryByText('Sem conexão com o Smarthouse')).toBeNull()
  })

  it.each(['room offline', 'room has no online lamps'])(
    '409 "%s": room is offline, no retry, and refetch',
    async (detail) => {
      commandReplies.push(() => json({ detail }, 409))
      const { user } = await renderHome()
      const before = stateCalls()
      await user.click(roomButton('Sala'))
      const toastEl = await screen.findByRole('status')
      expect(within(toastEl).getByText('Sala está offline')).toBeTruthy()
      expect(within(toastEl).queryByRole('button')).toBeNull()
      await waitFor(() => expect(stateCalls()).toBe(before + 1))
    },
  )

  it('409 "room has no lamps": refetch only, no toast', async () => {
    commandReplies.push(() => json({ detail: 'room has no lamps' }, 409))
    const { user } = await renderHome()
    const before = stateCalls()
    await user.click(roomButton('Sala'))
    await waitFor(() => expect(stateCalls()).toBe(before + 1))
    expect(screen.queryByRole('status')).toBeNull()
  })
})

describe('live updates', () => {
  it('patches a lamp on lamp.updated', async () => {
    await renderHome()
    act(() => {
      sourceOf().emit('lamp.updated', lamp('abajur', 'Abajur', { power: true, brightness: 1 }))
    })
    expect(within(lampRow('Abajur')).getByText('Noturna')).toBeTruthy()
    expect(within(roomRegion('Sala')).getByText('2 de 3 acesas · 1 offline')).toBeTruthy()
    expect(screen.getByText('2 de 6 lâmpadas acesas · 3 offline')).toBeTruthy()
  })

  it('patches the online flag on lamp.online', async () => {
    await renderHome()
    act(() => {
      sourceOf().emit('lamp.online', { id: 'canto', online: true })
    })
    expect(within(lampRow('Canto')).getByText('Apagada')).toBeTruthy()
    expect(within(roomRegion('Sala')).getByText('1 de 3 acesas')).toBeTruthy()
    act(() => {
      sourceOf().emit('lamp.online', { id: 'teto', online: false })
    })
    expect(within(lampRow('Teto')).getByText('Offline')).toBeTruthy()
    expect(roomButton('Sala').getAttribute('aria-pressed')).toBe('false')
  })

  it('refetches the state on (re)connect', async () => {
    await renderHome()
    state.rooms[1]!.lamps[0]!.power = true
    state.rooms[1]!.lamps[0]!.brightness = 25
    act(() => sourceOf().open())
    await waitFor(() => expect(within(lampRow('Cabeceira')).getByText('Repouso')).toBeTruthy())
    expect(roomButton('Quarto').getAttribute('aria-pressed')).toBe('true')
  })
})

describe('live patches during in-flight requests', () => {
  it('keeps an SSE patch received while GET /api/state was in flight', async () => {
    await renderHome()
    const stale = makeState()
    let release: (response: Response) => void = () => {}
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => (release = resolve)))
    act(() => sourceOf().open())
    act(() => {
      sourceOf().emit('lamp.updated', lamp('abajur', 'Abajur', { power: true, brightness: 1 }))
      sourceOf().emit('lamp.online', { id: 'canto', online: true })
    })
    await act(async () => release(json(stale)))
    expect(within(lampRow('Abajur')).getByText('Noturna')).toBeTruthy()
    expect(within(lampRow('Canto')).getByText('Apagada')).toBeTruthy()
  })

  it('keeps an SSE patch received while the room command was in flight', async () => {
    let release: (response: Response) => void = () => {}
    commandReplies.push(() => new Promise<Response>((resolve) => (release = resolve)))
    const { user } = await renderHome()
    const staleRoom = makeState().rooms[0]!
    await user.click(roomButton('Sala'))
    act(() => {
      sourceOf().emit('lamp.updated', lamp('teto', 'Teto', { power: true, brightness: 100 }))
      sourceOf().emit('lamp.online', { id: 'canto', online: true })
    })
    await act(async () => release(json(result(staleRoom))))
    await waitFor(() => expect(roomButton('Sala').getAttribute('aria-busy')).toBe('false'))
    expect(within(lampRow('Teto')).getByText('Atividade')).toBeTruthy()
    expect(within(lampRow('Canto')).getByText('Apagada')).toBeTruthy()
  })
})

describe('retry while busy', () => {
  it('keeps the toast open when the retry is ignored because a command is in flight', async () => {
    commandReplies.push(() => json({ detail: 'room command failed' }, 502))
    commandReplies.push(() => new Promise<Response>(() => {}))
    const { user } = await renderHome()
    await user.click(roomButton('Sala'))
    const toastEl = await screen.findByRole('status')
    await user.click(roomButton('Sala'))
    await user.click(within(toastEl).getByRole('button', { name: 'Tentar de novo' }))
    expect(commandCalls()).toHaveLength(2)
    // sonner dismisses on the next animation frame and marks the toast data-removed.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(toastEl.closest('[data-sonner-toast]')?.getAttribute('data-removed')).toBe('false')
  })
})

describe('desktop top bar', () => {
  it('shows the brand and the current section', async () => {
    await renderHome()
    expect(screen.getByText('Smarthouse')).toBeTruthy()
    const nav = screen.getByRole('navigation')
    expect(within(nav).getByText('Casa').getAttribute('aria-current')).toBe('page')
  })

  it('shows the connection status once the stream opened, and keeps it through a blip', async () => {
    await renderHome()
    expect(screen.queryByText(/^Conectado/)).toBeNull()
    act(() => sourceOf().open())
    expect(await screen.findByText('Conectado · 3 de 6 online')).toBeTruthy()
    // A drop shorter than 2 s is not shown anywhere (see "connection banner").
    act(() => sourceOf().fail(false))
    expect(screen.getByText('Conectado · 3 de 6 online')).toBeTruthy()
    expect(screen.queryByText('Reconectando…')).toBeNull()
  })
})

describe('lamp rows', () => {
  it('select a lamp on tap, offline lamps included (desktop)', async () => {
    desktop = true
    const { user } = await renderHome()
    await user.click(lampRow('Canto'))
    expect(lampRow('Canto').getAttribute('aria-current')).toBe('true')
    await user.click(lampRow('Teto'))
    expect(lampRow('Teto').getAttribute('aria-current')).toBe('true')
    expect(lampRow('Canto').getAttribute('aria-current')).toBeNull()
  })
})

function lampCalls(): { url: string; body: unknown }[] {
  return commandCalls().filter((call) => call.url.startsWith('/api/lamps/'))
}

const sliderText = (name: string) =>
  screen.getByRole('slider', { name }).getAttribute('aria-valuetext')

describe('lamp control on mobile', () => {
  it('opens full screen from a lamp row and goes back with Voltar', async () => {
    const { user } = await renderHome()
    await user.click(lampRow('Teto'))
    expect(screen.getByRole('heading', { name: 'Teto' })).toBeTruthy()
    expect(screen.getByText('Sala · online')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Casa' })).toBeNull()
    expect(window.history.state).toMatchObject({ lamp: 'teto' })
    await user.click(screen.getByRole('button', { name: 'Voltar' }))
    expect(await screen.findByRole('heading', { name: 'Casa' })).toBeTruthy()
    expect(window.history.state?.lamp ?? null).toBeNull()
  })

  it('closes on the browser back gesture (popstate)', async () => {
    const { user } = await renderHome()
    await user.click(lampRow('Abajur'))
    act(() => window.history.back())
    expect(await screen.findByRole('heading', { name: 'Casa' })).toBeTruthy()
  })

  it('opened from a reload, Voltar clears the selection without leaving the app', async () => {
    window.history.replaceState({ lamp: 'teto' }, '')
    const back = vi.spyOn(window.history, 'back')
    render(<App now={() => NOW} />)
    expect(await screen.findByRole('heading', { name: 'Teto' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Voltar' }))
    expect(await screen.findByRole('heading', { name: 'Casa' })).toBeTruthy()
    expect(back).not.toHaveBeenCalled()
    expect(window.history.state?.lamp ?? null).toBeNull()
  })

  it('shows the skeleton until the state loads', async () => {
    window.history.replaceState({ lamp: 'teto' }, '')
    let release: (response: Response) => void = () => {}
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => (release = resolve)))
    render(<App now={() => NOW} />)
    await homeMounted()
    expect(screen.getByText('Lendo a lâmpada…')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Voltar' })).toBeTruthy()
    await act(async () => release(json(state)))
    expect(await screen.findByRole('heading', { name: 'Teto' })).toBeTruthy()
  })

  it('falls back to Home when the lamp is gone, clearing the selection and history', async () => {
    window.history.replaceState({ lamp: 'gone' }, '')
    render(<App now={() => NOW} />)
    expect(await screen.findByRole('heading', { name: 'Casa' })).toBeTruthy()
    await waitFor(() => expect(window.history.state?.lamp ?? null).toBeNull())
    // The id is forgotten: when it comes back the control does not reopen by itself.
    state.rooms[0]!.lamps.push(lamp('gone', 'Voltou'))
    act(() => sourceOf().emit('config.reloaded', { at: '2026-12-20T10:00:00Z' }))
    await waitFor(() => expect(lampRow('Voltou')).toBeTruthy())
    expect(screen.getByRole('heading', { name: 'Casa' })).toBeTruthy()
  })

  it('after a gone lamp, opening another pushes an entry (back gesture stays in the app)', async () => {
    window.history.replaceState({ lamp: 'gone' }, '')
    render(<App now={() => NOW} />)
    await screen.findByRole('heading', { name: 'Casa' })
    await waitFor(() => expect(window.history.state?.lamp ?? null).toBeNull())
    const push = vi.spyOn(window.history, 'pushState')
    const back = vi.spyOn(window.history, 'back')
    await userEvent.click(lampRow('Teto'))
    expect(push).toHaveBeenCalledWith({ lamp: 'teto' }, '')
    await userEvent.click(screen.getByRole('button', { name: 'Voltar' }))
    expect(back).toHaveBeenCalled()
    expect(await screen.findByRole('heading', { name: 'Casa' })).toBeTruthy()
  })
})

describe('lamp control on desktop', () => {
  it('fills the right panel and marks the selected row', async () => {
    desktop = true
    const push = vi.spyOn(window.history, 'pushState')
    const replace = vi.spyOn(window.history, 'replaceState')
    const { user } = await renderHome()
    expect(screen.getByText('Escolha uma lâmpada')).toBeTruthy()
    await user.click(lampRow('Teto'))
    expect(screen.getByRole('heading', { name: 'Casa' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Teto' })).toBeTruthy()
    expect(screen.queryByText('Escolha uma lâmpada')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Voltar' })).toBeNull()
    expect(lampRow('Teto').getAttribute('aria-current')).toBe('true')
    await user.click(lampRow('Abajur'))
    expect(screen.getByRole('heading', { name: 'Abajur' })).toBeTruthy()
    expect(push).toHaveBeenCalledTimes(1)
    expect(replace).toHaveBeenLastCalledWith({ lamp: 'abajur' }, '')
  })
})

describe('lamp commands end to end', () => {
  it('sends the step after the debounce and keeps it optimistically', async () => {
    lampReplies.push(() => json(lamp('teto', 'Teto', { power: true, brightness: 100 })))
    const { user } = await renderHome()
    await user.click(lampRow('Teto'))
    screen.getByRole('slider', { name: 'Brilho' }).focus()
    await user.keyboard('{ArrowRight}')
    expect(sliderText('Brilho')).toBe('Atividade')
    await waitFor(() => expect(lampCalls()).toHaveLength(1))
    expect(lampCalls()[0]).toEqual({ url: '/api/lamps/teto/command', body: { brightness: 100 } })
    expect(sliderText('Brilho')).toBe('Atividade')
  })

  it('502: rolls back, toasts with retry', async () => {
    lampReplies.push(() => json({ detail: 'lamp command failed' }, 502))
    const { user } = await renderHome()
    await user.click(lampRow('Teto'))
    screen.getByRole('slider', { name: 'Brilho' }).focus()
    await user.keyboard('{ArrowLeft}')
    expect(sliderText('Brilho')).toBe('Ambiente')
    const toastEl = await screen.findByRole('status')
    expect(within(toastEl).getByText('Teto não respondeu')).toBeTruthy()
    expect(within(toastEl).getByText('Voltou ao ajuste anterior.')).toBeTruthy()
    expect(sliderText('Brilho')).toBe('Leitura')
    lampReplies.push(() => json(lamp('teto', 'Teto', { power: true, brightness: 50 })))
    await user.click(within(toastEl).getByRole('button', { name: 'Tentar de novo' }))
    await waitFor(() => expect(lampCalls()).toHaveLength(2))
    expect(lampCalls()[1]!.body).toEqual({ brightness: 50 })
  })

  it('409: rolls back, refetches and shows the offline state', async () => {
    lampReplies.push(() => {
      state.rooms[0]!.lamps[0]!.online = false
      return json({ detail: 'lamp offline' }, 409)
    })
    const { user } = await renderHome()
    await user.click(lampRow('Teto'))
    screen.getByRole('slider', { name: 'Brilho' }).focus()
    await user.keyboard('{ArrowLeft}')
    expect(await screen.findByText('Teto ficou offline')).toBeTruthy()
    expect(await screen.findByText('Lâmpada offline')).toBeTruthy()
    expect(sliderText('Brilho')).toBe('Leitura')
  })

  it('an off lamp sends its edits and keeps the notice', async () => {
    lampReplies.push(() => json(lamp('abajur', 'Abajur', { brightness: 75 })))
    const { user } = await renderHome()
    await user.click(lampRow('Abajur'))
    expect(screen.getByText('Sala · apagada')).toBeTruthy()
    screen.getByRole('slider', { name: 'Brilho' }).focus()
    await user.keyboard('{ArrowRight}')
    await waitFor(() => expect(lampCalls()).toHaveLength(1))
    expect(lampCalls()[0]!.body).toEqual({ brightness: 75 })
    expect(screen.getByText(/Eles são aplicados quando a lâmpada acender\./)).toBeTruthy()
  })
})

describe('optimistic state vs SSE', () => {
  it('pending edits win for their fields; SSE wins for the others and after settling', async () => {
    let release: (response: Response) => void = () => {}
    lampReplies.push(() => new Promise<Response>((resolve) => (release = resolve)))
    const { user } = await renderHome()
    await user.click(lampRow('Teto'))
    screen.getByRole('slider', { name: 'Brilho' }).focus()
    await user.keyboard('{ArrowLeft}')
    await waitFor(() => expect(lampCalls()).toHaveLength(1))
    // Another client changes the lamp while our command is in flight.
    act(() => {
      sourceOf().emit(
        'lamp.updated',
        lamp('teto', 'Teto', { power: true, brightness: 100, color_temp: 0 }),
      )
    })
    expect(sliderText('Brilho')).toBe('Ambiente')
    expect(sliderText('Temperatura')).toBe('Quente')
    // Our (older) response must not clobber the newer SSE patch.
    await act(async () => release(json(lamp('teto', 'Teto', { power: true, brightness: 50 }))))
    await waitFor(() => expect(sliderText('Brilho')).toBe('Atividade'))
    expect(sliderText('Temperatura')).toBe('Quente')
  })

  it('the Home row shows the optimistic state too', async () => {
    desktop = true
    lampReplies.push(() => new Promise<Response>(() => {}))
    const { user } = await renderHome()
    await user.click(lampRow('Teto'))
    screen.getByRole('slider', { name: 'Brilho' }).focus()
    await user.keyboard('{End}')
    expect(within(lampRow('Teto')).getByText('Atividade')).toBeTruthy()
  })
})

const editorBox = () => screen.findByRole('textbox', { name: 'Editor de YAML' })
const configGets = () =>
  fetchMock.mock.calls.filter(
    ([input, init]) => String(input) === '/api/config' && (init?.method ?? 'GET') === 'GET',
  ).length

describe('configuration screen navigation', () => {
  it('desktop: the Configuração pill opens the editor and Casa comes back', async () => {
    desktop = true
    const { user } = await renderHome()
    const nav = screen.getByRole('navigation', { name: 'Principal' })
    expect(
      within(nav).getByRole('button', { name: 'Configuração' }).getAttribute('aria-current'),
    ).toBeNull()
    await user.click(within(nav).getByRole('button', { name: 'Configuração' }))
    expect(await editorBox()).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Editor de YAML' })).toBeTruthy()
    expect(window.history.state).toEqual({ view: 'config' })
    const configNav = screen.getByRole('navigation', { name: 'Principal' })
    expect(within(configNav).getByText('Configuração').getAttribute('aria-current')).toBe('page')
    await user.click(within(configNav).getByRole('button', { name: 'Casa' }))
    expect(await screen.findByRole('heading', { name: 'Casa' })).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Editor de YAML' })).toBeNull()
  })

  it('desktop: the back gesture from the editor restores the open lamp', async () => {
    desktop = true
    const { user } = await renderHome()
    await user.click(lampRow('Teto'))
    await user.click(
      within(screen.getByRole('navigation', { name: 'Principal' })).getByRole('button', {
        name: 'Configuração',
      }),
    )
    await editorBox()
    act(() => window.history.back())
    expect(await screen.findByRole('heading', { name: 'Casa' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Teto' })).toBeTruthy()
    expect(lampRow('Teto').getAttribute('aria-current')).toBe('true')
  })

  it('mobile: the gear opens the editor, Voltar and the back gesture come back', async () => {
    const { user } = await renderHome()
    const gear = within(screen.getByRole('main')).getByRole('button', { name: 'Configuração' })
    await user.click(gear)
    expect(await editorBox()).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Casa' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Voltar' }))
    expect(await screen.findByRole('heading', { name: 'Casa' })).toBeTruthy()

    await user.click(within(screen.getByRole('main')).getByRole('button', { name: 'Configuração' }))
    await editorBox()
    act(() => window.history.back())
    expect(await screen.findByRole('heading', { name: 'Casa' })).toBeTruthy()
  })

  it('opened from a reload, Voltar returns home without leaving the app', async () => {
    window.history.replaceState({ view: 'config' }, '')
    const back = vi.spyOn(window.history, 'back')
    render(<App now={() => NOW} />)
    await editorBox()
    await userEvent.click(screen.getByRole('button', { name: 'Voltar' }))
    expect(await screen.findByRole('heading', { name: 'Casa' })).toBeTruthy()
    expect(back).not.toHaveBeenCalled()
    expect(window.history.state).toBeNull()
  })

  it('opening a lamp after the editor still pushes its own entry', async () => {
    const { user } = await renderHome()
    await user.click(within(screen.getByRole('main')).getByRole('button', { name: 'Configuração' }))
    await editorBox()
    await user.click(screen.getByRole('button', { name: 'Voltar' }))
    await screen.findByRole('heading', { name: 'Casa' })
    const push = vi.spyOn(window.history, 'pushState')
    await user.click(lampRow('Teto'))
    expect(push).toHaveBeenCalledWith({ lamp: 'teto' }, '')
  })

  it('the editor is reachable when the home fails to load (no config yet)', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/state') return json({ detail: 'config not found' }, 404)
      if (url === '/api/config') return json({ detail: 'config not found' }, 404)
      if (url === '/api/config/validate') return json({ valid: true, issues: [], unassigned: [] })
      throw new Error(`unexpected request ${url}`)
    })
    render(<App now={() => NOW} />)
    expect(await screen.findByRole('alert')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Configuração' }))
    expect(await screen.findByText('Ainda não há configuração')).toBeTruthy()
  })

  it('desktop: the failed home keeps the top bar', async () => {
    desktop = true
    fetchMock.mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/state') return json({ detail: 'boom' }, 500)
      if (url === '/api/config') return json({ text: configText })
      if (url === '/api/config/validate') return json({ valid: true, issues: [], unassigned: [] })
      throw new Error(`unexpected request ${url}`)
    })
    render(<App now={() => NOW} />)
    await screen.findByRole('alert')
    const nav = screen.getByRole('navigation', { name: 'Principal' })
    await userEvent.click(within(nav).getByRole('button', { name: 'Configuração' }))
    expect(await editorBox()).toBeTruthy()
  })
})

describe('config.reloaded reaches the editor', () => {
  it('refetches the text over the single event stream', async () => {
    const { user } = await renderHome()
    await user.click(within(screen.getByRole('main')).getByRole('button', { name: 'Configuração' }))
    const box = (await editorBox()) as HTMLTextAreaElement
    await waitFor(() => expect(box.value).toBe(configText))
    expect(configGets()).toBe(1)
    configText = 'rooms: []\n'
    act(() => sourceOf().emit('config.reloaded', { at: '2026-12-20T10:00:00Z' }))
    await waitFor(() => expect(box.value).toBe('rooms: []\n'))
    expect(configGets()).toBe(2)
    expect(FakeEventSource.instances).toHaveLength(1)
  })
})

describe('the editor draft survives navigation', () => {
  const pill = (name: string) =>
    within(screen.getByRole('navigation', { name: 'Principal' })).getByRole('button', { name })

  it('desktop: edits and "Alterado" are still there after Casa and back', async () => {
    desktop = true
    const { user } = await renderHome()
    await user.click(pill('Configuração'))
    const box = (await editorBox()) as HTMLTextAreaElement
    await waitFor(() => expect(box.value).toBe(configText))
    await user.type(box, '# draft')
    await user.click(pill('Casa'))
    await screen.findByRole('heading', { name: 'Casa' })
    await user.click(pill('Configuração'))
    const again = (await editorBox()) as HTMLTextAreaElement
    expect(again.value).toBe(`${configText}# draft`)
    expect(screen.getByText('Alterado')).toBeTruthy()
    expect(configGets()).toBe(1)
  })

  it('mobile: edits survive the back gesture', async () => {
    const { user } = await renderHome()
    await user.click(within(screen.getByRole('main')).getByRole('button', { name: 'Configuração' }))
    const box = (await editorBox()) as HTMLTextAreaElement
    await waitFor(() => expect(box.value).toBe(configText))
    await user.type(box, '# draft')
    act(() => window.history.back())
    await screen.findByRole('heading', { name: 'Casa' })
    await user.click(within(screen.getByRole('main')).getByRole('button', { name: 'Configuração' }))
    expect(((await editorBox()) as HTMLTextAreaElement).value).toBe(`${configText}# draft`)
    expect(screen.getByText('Alterado')).toBeTruthy()
  })

  it('a reload while the editor is closed replaces a clean text', async () => {
    const { user } = await renderHome()
    const gear = () =>
      within(screen.getByRole('main')).getByRole('button', { name: 'Configuração' })
    await user.click(gear())
    const box = (await editorBox()) as HTMLTextAreaElement
    await waitFor(() => expect(box.value).toBe(configText))
    await user.click(screen.getByRole('button', { name: 'Voltar' }))
    await screen.findByRole('heading', { name: 'Casa' })
    configText = 'rooms: []\n'
    act(() => sourceOf().emit('config.reloaded', { at: '2026-12-20T10:00:00Z' }))
    await waitFor(() => expect(configGets()).toBe(2))
    await user.click(gear())
    expect(((await editorBox()) as HTMLTextAreaElement).value).toBe('rooms: []\n')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(configGets()).toBe(2)
  })

  it('a reload while closed with edits shows the conflict on return', async () => {
    const { user } = await renderHome()
    const gear = () =>
      within(screen.getByRole('main')).getByRole('button', { name: 'Configuração' })
    await user.click(gear())
    const box = (await editorBox()) as HTMLTextAreaElement
    await waitFor(() => expect(box.value).toBe(configText))
    await user.type(box, '# mine')
    await user.click(screen.getByRole('button', { name: 'Voltar' }))
    await screen.findByRole('heading', { name: 'Casa' })
    configText = 'rooms: []\n'
    act(() => sourceOf().emit('config.reloaded', { at: '2026-12-20T10:00:00Z' }))
    await waitFor(() => expect(configGets()).toBe(2))
    await user.click(gear())
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('O arquivo mudou fora deste editor')).toBeTruthy()
    expect(((await editorBox()) as HTMLTextAreaElement).value).toBe(
      'rooms:\n  - id: sala\n    name: Sala\n# mine',
    )
  })

  it('guards the page unload only while there are unsynced edits', async () => {
    const unload = () => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }
    const { user } = await renderHome()
    expect(unload()).toBe(false)
    expect(configGets()).toBe(0) // lazy: nothing is fetched before the editor opens
    await user.click(within(screen.getByRole('main')).getByRole('button', { name: 'Configuração' }))
    const box = (await editorBox()) as HTMLTextAreaElement
    await waitFor(() => expect(box.value).toBe(configText))
    expect(unload()).toBe(false)
    await user.type(box, '# x')
    expect(unload()).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Voltar' }))
    await screen.findByRole('heading', { name: 'Casa' })
    expect(unload()).toBe(true)
  })
})

// ---- #42: loading, error, reconnecting states ----

function deferred(): { reply: Reply; release: (response: Response) => void } {
  let release: (response: Response) => void = () => {}
  const promise = new Promise<Response>((resolve) => (release = resolve))
  // Every request reading it gets its own body.
  return { reply: () => promise.then((response) => response.clone()), release }
}

function topBarEl(): HTMLElement {
  const header = screen.getByRole('navigation', { name: 'Principal' }).closest('header')
  if (!header) throw new Error('no top bar')
  return header
}

const NETWORK_BODY = 'Sem conexão com o Smarthouse. Confira a rede e tente de novo.'
const SERVER_BODY = 'O Smarthouse não respondeu. Tente de novo.'
const AUTO_CAPTION = 'A casa aparece sozinha quando o Smarthouse voltar.'
const MISSING_BODY =
  'Monte seus cômodos e lâmpadas no editor de YAML. A casa aparece aqui assim que você sincronizar.'
const INVALID_BODY =
  'O config.yaml salvo não é válido, então a casa não pode ser montada. Corrija no editor.'

function report(...issues: { message: string; line: number | null }[]) {
  return {
    valid: false,
    issues: issues.map((issue) => ({ path: ['rooms'], column: null, ...issue })),
    unassigned: [],
  }
}

describe('Home loading skeleton', () => {
  it('mobile: header and room placeholders, busy, no rooms yet', async () => {
    stateReply = deferred().reply
    render(<App now={() => NOW} />)
    // Past the gate (its checking skeleton looks the same): the Home's own skeleton.
    await homeMounted()
    const main = screen.getByRole('main', { name: 'Carregando a casa' })
    expect(main.getAttribute('aria-busy')).toBe('true')
    expect(main.querySelectorAll('[data-skeleton="lamp-row"]').length).toBeGreaterThan(0)
    for (const row of main.querySelectorAll('[data-skeleton="lamp-row"]')) {
      expect(row.className).toMatch(/h-\[60px\]/)
    }
    expect(screen.queryByRole('heading', { name: 'Casa' })).toBeNull()
    // The outline is the desktop panel (hidden below lg).
    expect(document.querySelector('[data-skeleton="panel"]')!.closest('aside')!.className).toMatch(
      /hidden lg:block/,
    )
  })

  it('lamp rows, header, room headers and caption match Paper', async () => {
    stateReply = deferred().reply
    render(<App now={() => NOW} />)
    // Past the gate (its checking skeleton looks the same): the Home's own skeleton.
    await homeMounted()
    const main = screen.getByRole('main', { name: 'Carregando a casa' })
    const rows = [...main.querySelectorAll<HTMLElement>('[data-skeleton="lamp-row"]')]
    expect(rows).toHaveLength(5)
    const nameWidths = rows.map((row) => {
      expect(row.className).toMatch(/\bborder-t\b/)
      expect(row.className).toMatch(/\bborder-border\b/)
      expect(row.parentElement!.className).not.toMatch(/\bgap-/)
      const [dot, name, spacer, value] = [...row.children] as HTMLElement[]
      expect(dot!.className).toMatch(/size-2\.5/)
      expect(dot!.className).toMatch(/rounded-full/)
      expect(name!.className).toMatch(/h-\[15px\]/)
      expect(spacer!.className).toMatch(/flex-1/)
      expect(value!.className).toMatch(/h-\[13px\]/)
      expect(value!.className).toMatch(/w-9\b/)
      return name!.className.match(/w-\[(\d+)px\]/)?.[1]
    })
    expect(nameWidths).toEqual(['150', '136', '122', '120', '140'])
    const header = main.querySelector<HTMLElement>('[data-skeleton="header"]')!
    expect(header.className).toMatch(/gap-3/)
    expect(header.className).toMatch(/pt-\[30px\]/)
    expect(header.className).toMatch(/pb-7/)
    expect(header.className).toMatch(/lg:pt-1\.5/)
    const [date, title, summary] = [...header.children] as HTMLElement[]
    expect(date!.className).toMatch(/h-\[13px\] w-\[150px\] rounded-\[8px\]/)
    expect(title!.className).toMatch(/h-\[30px\] w-24 rounded-\[10px\]/)
    expect(summary!.className).toMatch(/h-3\.5 w-\[180px\] rounded-\[8px\]/)
    const roomHeads = [...main.querySelectorAll<HTMLElement>('[data-skeleton="room-header"]')]
    expect(roomHeads.map((h) => h.className.includes('pb-3.5'))).toEqual([true, true])
    expect(roomHeads[0]!.querySelector('.w-\\[72px\\].h-\\[18px\\]')).toBeTruthy()
    expect(roomHeads[0]!.querySelector('.w-\\[110px\\].h-\\[13px\\]')).toBeTruthy()
    expect(roomHeads[1]!.querySelector('.w-16.h-\\[18px\\]')).toBeTruthy()
    expect(roomHeads[1]!.querySelector('.w-24.h-\\[13px\\]')).toBeTruthy()
    const caption = screen.getByText('Buscando suas lâmpadas na rede…')
    expect(caption.className).toMatch(/text-center/)
    expect(caption.className).toMatch(/text-caption leading-4 text-muted/)
    expect(caption.parentElement!.className).toMatch(/px-6 pt-3/)
  })

  it('desktop: the 600 px column, a dashed 520×452 outline and no top-bar status', async () => {
    desktop = true
    const { reply, release } = deferred()
    stateReply = reply
    render(<App now={() => NOW} />)
    await homeMounted()
    const panel = document.querySelector('[data-skeleton="panel"]')
    expect(panel).toBeTruthy()
    expect(panel!.className).toMatch(/border-dashed/)
    expect(panel!.className).toMatch(/rounded-xl/)
    expect(panel!.className).toMatch(/w-\[520px\]/)
    expect(panel!.className).toMatch(/h-\[452px\]/)
    expect(screen.queryByText('Escolha uma lâmpada')).toBeNull()
    // Even with the stream open, nothing to summarize yet.
    act(() => sourceOf().open())
    expect(within(topBarEl()).queryByText(/Conectado|Reconectando/)).toBeNull()
    await act(async () => release(json(state)))
    expect(await screen.findByText('Conectado · 3 de 6 online')).toBeTruthy()
  })
})

describe('Home error screens', () => {
  it.each([
    ['network', () => Promise.reject(new TypeError('Failed to fetch')), NETWORK_BODY],
    ['500', () => json({ detail: 'boom' }, 500), SERVER_BODY],
    ['503', () => json({ detail: 'state store unavailable' }, 503), SERVER_BODY],
  ] as [string, Reply, string][])(
    '%s: cannot load, retry and the auto caption',
    async (_, reply, body) => {
      stateReply = reply
      render(<App now={() => NOW} />)
      expect(
        await screen.findByRole('heading', { name: 'Não foi possível carregar a casa' }),
      ).toBeTruthy()
      expect(screen.getByText(body)).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeTruthy()
      expect(screen.getByText(AUTO_CAPTION)).toBeTruthy()
      // Header: date and "Casa", no summary; the gear stays on mobile.
      expect(screen.getByText('Sábado, 19 de dezembro')).toBeTruthy()
      expect(screen.getByRole('heading', { name: 'Casa' })).toBeTruthy()
      expect(screen.queryByText(/lâmpadas acesas/)).toBeNull()
      expect(screen.getByRole('button', { name: 'Configuração' })).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Abrir configuração' })).toBeNull()
    },
  )

  it('timeout (10 s): the "não respondeu" body, not "Sem conexão"', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    stateReply = (init) => hang(init)
    render(<App now={() => NOW} />)
    await homeMounted()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(
      await screen.findByRole('heading', { name: 'Não foi possível carregar a casa' }),
    ).toBeTruthy()
    expect(screen.getByText(SERVER_BODY)).toBeTruthy()
    expect(screen.queryByText(NETWORK_BODY)).toBeNull()
  })

  it('"Tentar de novo" refetches and shows the house', async () => {
    stateReply = () => Promise.reject(new TypeError('Failed to fetch'))
    render(<App now={() => NOW} />)
    const retry = await screen.findByRole('button', { name: 'Tentar de novo' })
    stateReply = null
    const before = stateCalls()
    await userEvent.click(retry)
    expect(await screen.findByRole('region', { name: 'Sala' })).toBeTruthy()
    expect(stateCalls()).toBe(before + 1)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('"Tentar de novo" is aria-busy and ignores clicks while in flight, keeping the screen', async () => {
    stateReply = () => Promise.reject(new TypeError('Failed to fetch'))
    render(<App now={() => NOW} />)
    const retry = await screen.findByRole('button', { name: 'Tentar de novo' })
    expect(retry.getAttribute('aria-busy')).toBe('false')
    const { reply, release } = deferred()
    stateReply = reply
    const before = stateCalls()
    await userEvent.click(retry)
    expect(retry.getAttribute('aria-busy')).toBe('true')
    await userEvent.click(retry)
    await userEvent.click(retry)
    expect(stateCalls()).toBe(before + 1)
    expect(screen.getByRole('heading', { name: 'Não foi possível carregar a casa' })).toBeTruthy()
    await act(async () => release(json(state)))
    expect(await screen.findByRole('region', { name: 'Sala' })).toBeTruthy()
  })

  it('"Tentar de novo" is busy during any refetch (stream, auto-retry) and ignores clicks', async () => {
    stateReply = () => Promise.reject(new TypeError('Failed to fetch'))
    render(<App now={() => NOW} />)
    const retry = await screen.findByRole('button', { name: 'Tentar de novo' })
    const { reply, release } = deferred()
    stateReply = reply
    act(() => sourceOf().emit('resync', {}))
    await waitFor(() => expect(retry.getAttribute('aria-busy')).toBe('true'))
    const before = stateCalls()
    await userEvent.click(retry)
    expect(stateCalls()).toBe(before)
    await act(async () => release(json(state)))
    expect(await screen.findByRole('region', { name: 'Sala' })).toBeTruthy()
  })

  it('a failed retry clears aria-busy and keeps the screen', async () => {
    stateReply = () => Promise.reject(new TypeError('Failed to fetch'))
    render(<App now={() => NOW} />)
    const retry = await screen.findByRole('button', { name: 'Tentar de novo' })
    await userEvent.click(retry)
    await waitFor(() => expect(retry.getAttribute('aria-busy')).toBe('false'))
    expect(screen.getByRole('heading', { name: 'Não foi possível carregar a casa' })).toBeTruthy()
  })

  it('404: no config yet; "Abrir configuração" opens the editor', async () => {
    stateReply = () => json({ detail: 'config not found' }, 404)
    render(<App now={() => NOW} />)
    expect(await screen.findByRole('heading', { name: 'Ainda não há configuração' })).toBeTruthy()
    expect(screen.getByText(MISSING_BODY)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Tentar de novo' })).toBeNull()
    expect(screen.queryByText(AUTO_CAPTION)).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Abrir configuração' }))
    expect(await editorBox()).toBeTruthy()
  })

  it.each([
    [
      'line and several issues',
      [
        { message: 'bad slug', line: 3 },
        { message: 'x', line: 9 },
      ],
      'Linha 3 · 1 de 2 problemas',
    ],
    ['line and one issue', [{ message: 'bad slug', line: 3 }], 'Linha 3'],
    [
      'no line and several issues',
      [
        { message: 'bad slug', line: null },
        { message: 'x', line: null },
      ],
      '1 de 2 problemas',
    ],
  ] as [string, { message: string; line: number | null }[], string][])(
    '422 (%s): config has errors, the first issue and "Abrir configuração"',
    async (_, issues, location) => {
      stateReply = () => json(report(...issues), 422)
      render(<App now={() => NOW} />)
      expect(await screen.findByRole('heading', { name: 'A configuração tem erros' })).toBeTruthy()
      expect(screen.getByText(INVALID_BODY)).toBeTruthy()
      expect(screen.getByText(location)).toBeTruthy()
      const message = screen.getByText('bad slug')
      expect(message.className).toMatch(/font-mono/)
      expect(message.parentElement!.className).toMatch(/\bgap-0\.5\b/)
      expect(screen.queryByText('x')).toBeNull()
      await userEvent.click(screen.getByRole('button', { name: 'Abrir configuração' }))
      expect(await editorBox()).toBeTruthy()
    },
  )

  it('422 with one issue and no line: only the message', async () => {
    stateReply = () => json(report({ message: 'bad slug', line: null }), 422)
    render(<App now={() => NOW} />)
    expect(await screen.findByRole('heading', { name: 'A configuração tem erros' })).toBeTruthy()
    expect(screen.getByText('bad slug')).toBeTruthy()
    expect(screen.queryByText(/Linha|problemas/)).toBeNull()
  })

  it('desktop: the error card with the top bar and no right panel', async () => {
    desktop = true
    stateReply = () => json({ detail: 'config not found' }, 404)
    render(<App now={() => NOW} />)
    expect(await screen.findByRole('heading', { name: 'Ainda não há configuração' })).toBeTruthy()
    expect(topBarEl()).toBeTruthy()
    expect(screen.queryByText('Escolha uma lâmpada')).toBeNull()
    expect(screen.queryByRole('complementary')).toBeNull()
  })
})

/** Pure fake timers: lets pending fetches and their renders settle without moving the clock. */
async function settle() {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
  }
}

const advanceBy = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

describe('Home auto-retry', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  async function renderFailed(reply: Reply) {
    stateReply = reply
    render(<App now={() => NOW} />)
    await settle()
  }

  it('network/server screen: refetches every 10 s until it recovers, then stops', async () => {
    await renderFailed(() => json({ detail: 'boom' }, 503))
    expect(screen.getByRole('heading', { name: 'Não foi possível carregar a casa' })).toBeTruthy()
    const before = stateCalls()
    await advanceBy(9_999)
    expect(stateCalls()).toBe(before)
    await advanceBy(1)
    expect(stateCalls()).toBe(before + 1)
    await settle()
    stateReply = null
    await advanceBy(10_000)
    await settle()
    expect(screen.getByRole('region', { name: 'Sala' })).toBeTruthy()
    const recovered = stateCalls()
    await advanceBy(30_000)
    expect(stateCalls()).toBe(recovered)
  })

  it('skips a tick while a refetch is still in flight', async () => {
    await renderFailed(() => Promise.reject(new TypeError('Failed to fetch')))
    await advanceBy(5_000)
    const { reply, release } = deferred()
    stateReply = reply
    act(() => sourceOf().emit('resync', {})) // in flight from 5 s (times out at 15 s)
    const before = stateCalls()
    await advanceBy(5_000) // the 10 s tick
    expect(stateCalls()).toBe(before)
    await act(async () => release(json(state)))
    await settle()
    expect(screen.getByRole('region', { name: 'Sala' })).toBeTruthy()
  })

  it('404 and 422 screens do not poll', async () => {
    await renderFailed(() => json({ detail: 'config not found' }, 404))
    expect(screen.getByRole('heading', { name: 'Ainda não há configuração' })).toBeTruthy()
    const before = stateCalls()
    await advanceBy(30_000)
    expect(stateCalls()).toBe(before)
  })

  it('pauses while the editor is open and resumes back on Home', async () => {
    await renderFailed(() => Promise.reject(new TypeError('Failed to fetch')))
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Configuração' })))
    await settle()
    expect(screen.getByRole('textbox', { name: 'Editor de YAML' })).toBeTruthy()
    const before = stateCalls()
    await advanceBy(30_000)
    expect(stateCalls()).toBe(before)
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Voltar' })))
    // history.back() pops on a jsdom task (real time), not on the fake clock.
    await act(async () => {
      await vi.waitFor(() => expect(window.history.state?.view ?? null).toBeNull())
    })
    await settle()
    expect(screen.getByRole('heading', { name: 'Não foi possível carregar a casa' })).toBeTruthy()
    await advanceBy(9_999)
    expect(stateCalls()).toBe(before)
    await advanceBy(1)
    expect(stateCalls()).toBe(before + 1)
  })

  it('stops on unmount', async () => {
    await renderFailed(() => Promise.reject(new TypeError('Failed to fetch')))
    expect(screen.getByRole('heading', { name: 'Não foi possível carregar a casa' })).toBeTruthy()
    cleanup()
    const before = stateCalls()
    await advanceBy(30_000)
    expect(stateCalls()).toBe(before)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('Home error precedence and recovery', () => {
  it.each([
    ['404', () => json({ detail: 'config not found' }, 404), 'Ainda não há configuração'],
    ['422', () => json(report({ message: 'bad slug', line: 2 }), 422), 'A configuração tem erros'],
  ] as [string, Reply, string][])('%s on a refetch replaces the rooms', async (_, reply, title) => {
    await renderHome()
    stateReply = reply
    act(() => sourceOf().emit('resync', {}))
    expect(await screen.findByRole('heading', { name: title })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Sala' })).toBeNull()
  })

  it.each([
    ['network', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['503', () => json({ detail: 'state store unavailable' }, 503)],
  ] as [string, Reply][])('%s on a refetch keeps the rooms', async (_, reply) => {
    await renderHome()
    stateReply = reply
    const before = stateCalls()
    act(() => sourceOf().emit('resync', {}))
    await waitFor(() => expect(stateCalls()).toBe(before + 1))
    await act(async () => {})
    expect(screen.getByRole('region', { name: 'Sala' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('an older refetch answering 404 after a newer 200 does not drop the rooms', async () => {
    await renderHome()
    const older = deferred()
    stateReply = older.reply
    act(() => sourceOf().emit('resync', {}))
    stateReply = null
    const before = stateCalls()
    act(() => sourceOf().emit('resync', {}))
    await waitFor(() => expect(stateCalls()).toBe(before + 1))
    await act(async () => {})
    await act(async () => older.release(json({ detail: 'config not found' }, 404)))
    await act(async () => {})
    expect(screen.getByRole('region', { name: 'Sala' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Ainda não há configuração' })).toBeNull()
  })

  it('recovers by itself after config.reloaded (a sync made the config valid)', async () => {
    stateReply = () => json(report({ message: 'bad slug', line: 2 }), 422)
    render(<App now={() => NOW} />)
    await screen.findByRole('heading', { name: 'A configuração tem erros' })
    act(() => sourceOf().open())
    stateReply = null
    act(() => sourceOf().emit('config.reloaded', { at: '2026-12-20T10:00:00Z' }))
    expect(await screen.findByRole('region', { name: 'Sala' })).toBeTruthy()
  })

  it('recovers by itself when the stream opens', async () => {
    stateReply = () => Promise.reject(new TypeError('Failed to fetch'))
    render(<App now={() => NOW} />)
    await screen.findByRole('heading', { name: 'Não foi possível carregar a casa' })
    stateReply = null
    act(() => sourceOf().open())
    expect(await screen.findByRole('region', { name: 'Sala' })).toBeTruthy()
  })

  it('mobile: an open lamp control falls back to the 404 screen and its history entry is cleared', async () => {
    const { user } = await renderHome()
    await user.click(lampRow('Teto'))
    expect(window.history.state).toMatchObject({ lamp: 'teto' })
    stateReply = () => json({ detail: 'config not found' }, 404)
    act(() => sourceOf().emit('resync', {}))
    expect(await screen.findByRole('heading', { name: 'Ainda não há configuração' })).toBeTruthy()
    await waitFor(() => expect(window.history.state?.lamp ?? null).toBeNull())
    // Back with a config, the lamp does not reopen by itself.
    stateReply = null
    act(() => sourceOf().emit('config.reloaded', { at: '2026-12-20T10:00:00Z' }))
    expect(await screen.findByRole('region', { name: 'Sala' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Casa' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Voltar' })).toBeNull()
  })

  it('desktop: a selected lamp falls back to the 422 screen without a panel', async () => {
    desktop = true
    const { user } = await renderHome()
    await user.click(lampRow('Teto'))
    expect(screen.getByRole('heading', { name: 'Teto' })).toBeTruthy()
    stateReply = () => json(report({ message: 'bad slug', line: 2 }), 422)
    act(() => sourceOf().emit('resync', {}))
    expect(await screen.findByRole('heading', { name: 'A configuração tem erros' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Teto' })).toBeNull()
    await waitFor(() => expect(window.history.state?.lamp ?? null).toBeNull())
  })
})

describe('connection banner', () => {
  // Real timers until Home is up, then pure fake timers: exact boundaries.
  async function renderLive() {
    render(<App now={() => NOW} />)
    await screen.findByRole('heading', { name: 'Casa' })
    vi.useFakeTimers()
  }
  async function open() {
    act(() => sourceOf().open())
    await settle()
  }
  const banner = () => screen.queryByText('Os estados podem estar desatualizados.')
  const bannerEl = () =>
    screen
      .getByText('Os estados podem estar desatualizados.')
      .closest('[role="status"]') as HTMLElement

  it('not before the stream ever opened', async () => {
    await renderLive()
    act(() => sourceOf().fail(true))
    await advanceBy(5000)
    expect(screen.queryByText('Reconectando…')).toBeNull()
  })

  it('shows after 2 s down, says "Conectado de novo" for 2 s on reconnect, then hides', async () => {
    await renderLive()
    await open()
    act(() => sourceOf().fail(false))
    await advanceBy(1999)
    expect(banner()).toBeNull()
    await advanceBy(1)
    const status = bannerEl()
    expect(status.getAttribute('aria-live')).toBe('polite')
    expect(within(status).getByText('Reconectando…')).toBeTruthy()
    // Placed in the Home header; the page stays usable.
    expect(status.closest('header')).toBeTruthy()
    expect(roomButton('Sala')).toBeTruthy()
    await open()
    expect(screen.getByText('Conectado de novo')).toBeTruthy()
    expect(banner()).toBeNull()
    await advanceBy(1999)
    expect(screen.getByText('Conectado de novo')).toBeTruthy()
    await advanceBy(1)
    expect(screen.queryByText('Conectado de novo')).toBeNull()
  })

  it('a short blip is never shown', async () => {
    await renderLive()
    await open()
    act(() => sourceOf().fail(false))
    await advanceBy(1999)
    expect(banner()).toBeNull()
    await open()
    expect(banner()).toBeNull()
    expect(screen.queryByText('Conectado de novo')).toBeNull()
    await advanceBy(5000)
    expect(screen.queryByText('Reconectando…')).toBeNull()
    expect(screen.queryByText('Conectado de novo')).toBeNull()
  })

  it('the spinner spins only without reduced motion', async () => {
    await renderLive()
    await open()
    act(() => sourceOf().fail(false))
    await advanceBy(2000)
    const icon = bannerEl().querySelector('svg')!
    expect(icon.getAttribute('class')).toMatch(/\banimate-spin\b/)
    expect(icon.getAttribute('class')).toMatch(/motion-reduce:animate-none/)
  })

  it('is not shown on the mobile lamp control', async () => {
    await renderLive()
    await open()
    act(() => fireEvent.click(lampRow('Teto')))
    act(() => sourceOf().fail(false))
    await advanceBy(2000)
    expect(screen.getByRole('heading', { name: 'Teto' })).toBeTruthy()
    expect(screen.queryByText('Reconectando…')).toBeNull()
  })

  it('desktop: the top bar shows the ring and "Reconectando…" in sync with the banner', async () => {
    desktop = true
    await renderLive()
    await open()
    const bar = topBarEl()
    expect(within(bar).getByText('Conectado · 3 de 6 online')).toBeTruthy()
    act(() => sourceOf().fail(false))
    await advanceBy(1999)
    expect(within(bar).getByText('Conectado · 3 de 6 online')).toBeTruthy()
    expect(banner()).toBeNull()
    await advanceBy(1)
    const dot = within(bar).getByText('Reconectando…').previousElementSibling as HTMLElement
    expect(dot.className).toMatch(/border-muted/)
    expect(dot.className).not.toMatch(/bg-accent/)
    expect(banner()).toBeTruthy()
    await open()
    const solid = within(bar).getByText('Conectado · 3 de 6 online')
      .previousElementSibling as HTMLElement
    expect(solid.className).toMatch(/bg-accent/)
    expect(within(bar).queryByText('Reconectando…')).toBeNull()
  })
})
