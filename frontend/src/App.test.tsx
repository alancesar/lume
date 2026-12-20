import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import type { Lamp, Room, RoomCommandResult, State } from './api/types'
import { FakeEventSource } from './test/FakeEventSource'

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
        lamps: [
          lamp('cabeceira', 'Cabeceira'),
          // Offline but reported on: must be ignored by the room button and the counts.
          lamp('luminaria', 'Luminária', { online: false, power: true, brightness: 100 }),
        ],
      },
      { id: 'escritorio', name: 'Escritório', icon: null, lamps: [] },
      {
        id: 'varanda',
        name: 'Varanda',
        icon: null,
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

type Reply = () => Response | Promise<Response>

let state: State
let commandReplies: Reply[]
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>

function commandCalls(): { url: string; body: unknown }[] {
  return fetchMock.mock.calls
    .filter(([input]) => String(input).endsWith('/command'))
    .map(([input, init]) => ({ url: String(input), body: JSON.parse(String(init?.body)) }))
}

function stateCalls(): number {
  return fetchMock.mock.calls.filter(([input]) => String(input) === '/api/state').length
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
  commandReplies = []
  FakeEventSource.instances = []
  vi.stubGlobal('EventSource', FakeEventSource)
  fetchMock = vi.fn<typeof fetch>(async (input) => {
    const url = String(input)
    if (url === '/api/state') return json(state)
    if (/^\/api\/rooms\/[^/]+\/command$/.test(url)) {
      const reply = commandReplies.shift()
      if (!reply) throw new Error(`unexpected command ${url}`)
      return reply()
    }
    throw new Error(`unexpected request ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  act(() => {
    toast.dismiss()
  })
  cleanup()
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

  it('network error: same copy as 502', async () => {
    commandReplies.push(() => Promise.reject(new TypeError('Failed to fetch')))
    const { user } = await renderHome()
    await user.click(roomButton('Sala'))
    const toastEl = await screen.findByRole('status')
    expect(within(toastEl).getByText('Sala não respondeu')).toBeTruthy()
    expect(within(toastEl).getByRole('button', { name: 'Tentar de novo' })).toBeTruthy()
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

  it('shows the connection status only while the stream is connected', async () => {
    await renderHome()
    expect(screen.queryByText(/^Conectado/)).toBeNull()
    act(() => sourceOf().open())
    expect(await screen.findByText('Conectado · 3 de 6 online')).toBeTruthy()
    act(() => sourceOf().fail(false))
    expect(screen.queryByText(/^Conectado/)).toBeNull()
  })
})

describe('lamp rows', () => {
  it('select a lamp on tap, offline lamps included', async () => {
    const { user } = await renderHome()
    await user.click(lampRow('Canto'))
    expect(lampRow('Canto').getAttribute('aria-current')).toBe('true')
    await user.click(lampRow('Teto'))
    expect(lampRow('Teto').getAttribute('aria-current')).toBe('true')
    expect(lampRow('Canto').getAttribute('aria-current')).toBeNull()
  })
})
