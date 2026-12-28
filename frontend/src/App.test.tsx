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
import type { GroupCommandResult, Lamp, State } from './api/types'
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
    supports_color_temp: true,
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
          // Offline but reported on: must be ignored by the counts.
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
let groupReplies: Reply[]
let lampReplies: Reply[]
let desktop: boolean
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>
let configText: string
let unassigned: string[]
let importReply: Reply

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

function card(name: string): HTMLElement {
  return screen.getByRole('article', { name })
}

function powerButton(name: string): HTMLElement {
  return within(card(name)).getByRole('button', { name: /^(Apagar|Acender) / })
}

const openLight = (name: string) =>
  userEvent.click(screen.getByRole('button', { name: `Ajustar luz de ${name}` }))

/** Slider texts and actions are read inside the sheet: the card behind has a "Brilho" too. */
const sheet = () => within(screen.getByRole('dialog'))
const sheetSlider = (name: string) => sheet().getByRole('slider', { name })
const sliderText = (name: string) => sheetSlider(name).getAttribute('aria-valuetext')
const cardText = (name: string) =>
  within(card(name)).getByRole('slider', { name: 'Brilho' }).getAttribute('aria-valuetext')
const openKey = () => (window.history.state as { light?: string } | null)?.light ?? null

/** Two spots in the group "Teto", one alone, all lit; the lamps of the group differ. */
function withGroupState() {
  state.rooms[0] = {
    id: 'sala',
    name: 'Sala',
    icon: null,
    lamps: [
      lamp('abajur', 'Abajur', { power: true }),
      lamp('spot-1', 'Spot 1', { power: true, brightness: 25 }),
      lamp('spot-2', 'Spot 2', { power: true, brightness: 75 }),
    ],
    groups: [{ id: 'teto', name: 'Teto', lamps: ['spot-1', 'spot-2'] }],
  }
}

beforeEach(() => {
  state = makeState()
  stateReply = null
  groupReplies = []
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
  unassigned = []
  importReply = () => {
    throw new Error('unexpected import')
  }
  configText = 'rooms:\n  - id: sala\n    name: Sala\n'
  fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input)
    if (url === '/api/state') return stateReply ? stateReply(init) : json(state)
    if (url === '/api/config' && (init?.method ?? 'GET') === 'GET')
      return json({ text: configText })
    if (url === '/api/config/validate') return json({ valid: true, issues: [], unassigned })
    if (url === '/api/onboarding/import') return importReply(init)
    if (/^\/api\/lamps\/[^/]+\/command$/.test(url)) {
      const reply = lampReplies.shift()
      if (!reply) throw new Error(`unexpected command ${url}`)
      return reply(init)
    }
    if (/^\/api\/groups\/[^/]+\/command$/.test(url)) {
      const reply = groupReplies.shift()
      if (!reply) throw new Error(`unexpected command ${url}`)
      return reply(init)
    }
    throw new Error(`unexpected request ${url}`)
  })
  // The onboarding gate (onboarding/gate.test.tsx) answers "onboarded" outside
  // fetchMock, so these Home tests and their call counts stay as they were.
  // So does the cloud step's question about remembered credentials: none.
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === '/api/onboarding/status')
      return Promise.resolve(json({ device_count: 1, has_config: true, onboarded: true }))
    if (url === '/api/onboarding/credentials')
      return Promise.resolve(json({ saved: false, region: null }))
    return fetchMock(input, init)
  })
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

  it('shows a card per lamp without a group, with its brightness and temperature', async () => {
    await renderHome()
    const sala = within(roomRegion('Sala')).getAllByRole('article')
    expect(sala.map((el) => within(el).getByRole('heading').textContent)).toEqual([
      'Teto',
      'Abajur',
      'Canto',
    ])
    expect(within(card('Teto')).getByText('Leitura')).toBeTruthy()
    expect(within(card('Teto')).getByText('Neutra')).toBeTruthy()
    expect(within(card('Abajur')).getByText('Ambiente')).toBeTruthy()
    expect(within(card('Canto')).getAllByText('Offline').length).toBeGreaterThan(0)
    expect(within(card('Luminária')).getAllByText('Offline').length).toBeGreaterThan(0)
  })

  it('shows the groups first, and never a grouped lamp by itself', async () => {
    withGroupState()
    await renderHome()
    const sala = within(roomRegion('Sala')).getAllByRole('article')
    expect(sala.map((el) => within(el).getByRole('heading').textContent)).toEqual([
      'Teto',
      'Abajur',
    ])
    expect(within(card('Teto')).getByText('2 lâmpadas · 2 acesas')).toBeTruthy()
  })

  it('has no room button', async () => {
    await renderHome()
    expect(screen.queryByRole('button', { name: /^(Apagar|Acender) Sala$/ })).toBeNull()
  })

  it('shows the empty-room row', async () => {
    await renderHome()
    expect(
      within(roomRegion('Escritório')).getByText('Nenhuma lâmpada neste cômodo ainda.'),
    ).toBeTruthy()
  })

  it('desktop: rooms with one card or none take half the row, in the order of the config', async () => {
    withGroupState() // Sala: the group "Teto" and one lamp alone, two cards
    state.rooms[1]!.groups = [{ id: 'cama', name: 'Cama', lamps: ['cabeceira', 'luminaria'] }]
    await renderHome()
    const names = ['Sala', 'Quarto', 'Escritório', 'Varanda']
    const headings = screen.getAllByRole('heading', { level: 2 })
    expect(headings.map((heading) => heading.textContent)).toEqual(names)
    const rooms = names.map(roomRegion)
    const grid = rooms[0]!.parentElement!
    expect(grid.className).toMatch(/lg:grid-cols-2/)
    expect(rooms.every((room) => room.parentElement === grid)).toBe(true)
    // Sala has two cards; Quarto (one group), Escritório (empty) and Varanda (one lamp) share rows.
    const wide = rooms.map((room) => room.classList.contains('lg:col-span-2'))
    expect(wide).toEqual([true, false, false, false])
  })

  it('never renders a brightness number or percentage', async () => {
    await renderHome()
    const text = document.body.textContent ?? ''
    expect(text).not.toMatch(/%/)
    expect(text).not.toMatch(/\b(75|100|50)\b/)
  })

  it('renders something minimal while the state loads, and on a load error', async () => {
    fetchMock.mockImplementation(async () => json({ detail: 'config not found' }, 404))
    render(<App now={() => NOW} />)
    expect(await screen.findByRole('alert')).toBeTruthy()
  })
})

describe('live updates', () => {
  it('patches a lamp on lamp.updated', async () => {
    await renderHome()
    act(() => {
      sourceOf().emit('lamp.updated', lamp('abajur', 'Abajur', { power: true, brightness: 1 }))
    })
    expect(within(card('Abajur')).getByText('Noturna')).toBeTruthy()
    expect(within(roomRegion('Sala')).getByText('2 de 3 acesas · 1 offline')).toBeTruthy()
    expect(screen.getByText('2 de 6 lâmpadas acesas · 3 offline')).toBeTruthy()
  })

  it('patches the online flag on lamp.online', async () => {
    await renderHome()
    act(() => {
      sourceOf().emit('lamp.online', { id: 'canto', online: true })
    })
    expect((powerButton('Canto') as HTMLButtonElement).disabled).toBe(false)
    expect(within(roomRegion('Sala')).getByText('1 de 3 acesas')).toBeTruthy()
    act(() => {
      sourceOf().emit('lamp.online', { id: 'teto', online: false })
    })
    expect((powerButton('Teto') as HTMLButtonElement).disabled).toBe(true)
    expect(powerButton('Teto').getAttribute('aria-pressed')).toBe('false')
  })

  it('refetches the state on (re)connect', async () => {
    await renderHome()
    state.rooms[1]!.lamps[0]!.power = true
    state.rooms[1]!.lamps[0]!.brightness = 25
    act(() => sourceOf().open())
    await waitFor(() => expect(within(card('Cabeceira')).getByText('Repouso')).toBeTruthy())
    expect(powerButton('Cabeceira').getAttribute('aria-pressed')).toBe('true')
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
    expect(within(card('Abajur')).getByText('Noturna')).toBeTruthy()
    expect((powerButton('Canto') as HTMLButtonElement).disabled).toBe(false)
  })

  it('keeps an SSE patch received while a group command was in flight', async () => {
    withGroupState()
    let release: (response: Response) => void = () => {}
    groupReplies.push(() => new Promise<Response>((resolve) => (release = resolve)))
    const { user } = await renderHome()
    const stale = state.rooms[0]!.lamps.slice(1).map((l) => ({ ...l, power: false }))
    await user.click(powerButton('Teto'))
    act(() => {
      sourceOf().emit('lamp.updated', lamp('spot-1', 'Spot 1', { power: true, brightness: 100 }))
    })
    await act(async () =>
      release(
        json({
          group: state.rooms[0]!.groups[0]!,
          lamps: stale,
          skipped_offline: [],
          failed: [],
        } satisfies GroupCommandResult),
      ),
    )
    await waitFor(() => expect(within(card('Teto')).getByText(/1 acesa/)).toBeTruthy())
    expect(cardText('Teto')).toBe('Atividade')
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

function lampCalls(): { url: string; body: unknown }[] {
  return commandCalls().filter((call) => call.url.startsWith('/api/lamps/'))
}

describe('the "Luz" sheet', () => {
  it('opens over the Home, which goes inert, and closes with Fechar', async () => {
    const { user } = await renderHome()
    await openLight('Teto')
    expect(sheet().getByRole('heading', { name: 'Luz · Teto' })).toBeTruthy()
    expect(sheet().getByText('Sala · online')).toBeTruthy()
    expect(screen.getByRole('main').closest('[inert]')).toBeTruthy()
    expect(openKey()).toBe('lamp:teto')
    await user.click(sheet().getByRole('button', { name: 'Fechar' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByRole('main').closest('[inert]')).toBeNull()
    expect(openKey()).toBeNull()
    // The focus is back on the card.
    expect(card('Teto').contains(document.activeElement)).toBe(true)
    expect(commandCalls()).toEqual([])
  })

  it('opens from the name of the card too', async () => {
    const { user } = await renderHome()
    await user.click(within(card('Teto')).getByRole('button', { name: /^Teto/ }))
    expect(sheet().getByRole('heading', { name: 'Luz · Teto' })).toBeTruthy()
  })

  it('does not open for an offline light', async () => {
    const { user } = await renderHome()
    await openLight('Canto')
    await user.click(within(card('Canto')).getByRole('button', { name: /^Canto/ }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('closes on the browser back gesture (popstate)', async () => {
    await renderHome()
    await openLight('Abajur')
    act(() => window.history.back())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByRole('heading', { name: 'Casa' })).toBeTruthy()
  })

  it('opened from a reload, Fechar closes it without leaving the app', async () => {
    window.history.replaceState({ light: 'lamp:teto' }, '')
    const back = vi.spyOn(window.history, 'back')
    render(<App now={() => NOW} />)
    expect(await screen.findByRole('dialog')).toBeTruthy()
    await userEvent.click(sheet().getByRole('button', { name: 'Fechar' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(back).not.toHaveBeenCalled()
    expect(openKey()).toBeNull()
  })

  it('after a reload, the Home skeleton shows until the state loads', async () => {
    window.history.replaceState({ light: 'lamp:teto' }, '')
    let release: (response: Response) => void = () => {}
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => (release = resolve)))
    render(<App now={() => NOW} />)
    await homeMounted()
    expect(screen.getByRole('main', { name: 'Carregando a casa' })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    await act(async () => release(json(state)))
    expect(await screen.findByRole('dialog')).toBeTruthy()
  })

  it('stays closed when the light is gone, clearing the history entry', async () => {
    window.history.replaceState({ light: 'lamp:gone' }, '')
    render(<App now={() => NOW} />)
    expect(await screen.findByRole('heading', { name: 'Casa' })).toBeTruthy()
    await waitFor(() => expect(openKey()).toBeNull())
    // The key is forgotten: when the lamp comes back the sheet does not reopen by itself.
    state.rooms[0]!.lamps.push(lamp('gone', 'Voltou'))
    act(() => sourceOf().emit('config.reloaded', { at: '2026-12-20T10:00:00Z' }))
    await waitFor(() => expect(card('Voltou')).toBeTruthy())
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('after a gone light, opening another pushes an entry (back gesture stays in the app)', async () => {
    window.history.replaceState({ light: 'lamp:gone' }, '')
    render(<App now={() => NOW} />)
    await screen.findByRole('heading', { name: 'Casa' })
    await waitFor(() => expect(openKey()).toBeNull())
    const push = vi.spyOn(window.history, 'pushState')
    const back = vi.spyOn(window.history, 'back')
    await openLight('Teto')
    expect(push).toHaveBeenCalledWith({ light: 'lamp:teto' }, '')
    await userEvent.click(sheet().getByRole('button', { name: 'Fechar' }))
    expect(back).toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})

describe('lamp commands end to end', () => {
  it('sends the step after the debounce and keeps it optimistically', async () => {
    lampReplies.push(() => json(lamp('teto', 'Teto', { power: true, brightness: 100 })))
    const { user } = await renderHome()
    within(card('Teto')).getByRole('slider', { name: 'Brilho' }).focus()
    await user.keyboard('{ArrowRight}')
    expect(cardText('Teto')).toBe('Atividade')
    await waitFor(() => expect(lampCalls()).toHaveLength(1))
    expect(lampCalls()[0]).toEqual({ url: '/api/lamps/teto/command', body: { brightness: 100 } })
    expect(cardText('Teto')).toBe('Atividade')
  })

  it('502: rolls back, toasts with retry, which works with the sheet open', async () => {
    lampReplies.push(() => json({ detail: 'lamp command failed' }, 502))
    const { user } = await renderHome()
    await openLight('Teto')
    sheetSlider('Brilho').focus()
    await user.keyboard('{ArrowLeft}')
    expect(sliderText('Brilho')).toBe('Ambiente')
    const toastEl = await screen.findByRole('status')
    expect(within(toastEl).getByText('Teto não respondeu')).toBeTruthy()
    expect(within(toastEl).getByText('Voltou ao ajuste anterior.')).toBeTruthy()
    expect(toastEl.closest('[inert]')).toBeNull()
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
    await openLight('Teto')
    sheetSlider('Brilho').focus()
    await user.keyboard('{ArrowLeft}')
    expect(await screen.findByText('Teto ficou offline')).toBeTruthy()
    expect(await sheet().findByText('Sala · offline')).toBeTruthy()
    expect(sheetSlider('Brilho').getAttribute('aria-disabled')).toBe('true')
    expect(sliderText('Brilho')).toBe('Leitura')
    // Its buttons are disabled now: the focus goes back to the card itself.
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.activeElement).toBe(card('Teto'))
  })

  it('an off lamp sends its edits and stays off', async () => {
    lampReplies.push(() => json(lamp('abajur', 'Abajur', { brightness: 75 })))
    const { user } = await renderHome()
    await openLight('Abajur')
    expect(sheet().getByText('Sala · apagada')).toBeTruthy()
    sheetSlider('Brilho').focus()
    await user.keyboard('{ArrowRight}')
    await waitFor(() => expect(lampCalls()).toHaveLength(1))
    expect(lampCalls()[0]!.body).toEqual({ brightness: 75 })
    expect(sheet().getByText('Sala · apagada')).toBeTruthy()
  })
})

describe('group commands end to end', () => {
  const answer = (failed: string[], patch: Partial<Lamp>) =>
    json({
      group: state.rooms[0]!.groups[0]!,
      lamps: state.rooms[0]!.lamps.slice(1).map((l) =>
        failed.includes(l.id) ? l : { ...l, ...patch },
      ),
      skipped_offline: [],
      failed,
    } satisfies GroupCommandResult)

  it('turns the whole group off with one request, optimistically', async () => {
    withGroupState()
    let release: (response: Response) => void = () => {}
    groupReplies.push(() => new Promise<Response>((resolve) => (release = resolve)))
    const { user } = await renderHome()
    await user.click(powerButton('Teto'))
    expect(powerButton('Teto').getAttribute('aria-pressed')).toBe('false')
    expect(within(roomRegion('Sala')).getByText('1 de 3 acesas')).toBeTruthy()
    expect(commandCalls()).toEqual([{ url: '/api/groups/teto/command', body: { power: false } }])
    await act(async () => release(answer([], { power: false })))
    expect(powerButton('Teto').getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('partial failure: names the lamp and its group, and keeps the others', async () => {
    withGroupState()
    groupReplies.push(() => answer(['spot-2'], { power: false }))
    const { user } = await renderHome()
    await user.click(powerButton('Teto'))
    const toastEl = await screen.findByRole('status')
    expect(within(toastEl).getByText('Spot 2 não respondeu')).toBeTruthy()
    expect(within(toastEl).getByText('Teto: as outras lâmpadas mudaram.')).toBeTruthy()
    expect(powerButton('Teto').getAttribute('aria-pressed')).toBe('true')
    expect(within(card('Teto')).getByText(/1 acesa/)).toBeTruthy()
  })

  it('the toast of a fast failure stays, also after a retry', async () => {
    withGroupState()
    const fail = () =>
      new Promise<Response>((resolve) =>
        setTimeout(() => resolve(json({ detail: 'group command failed' }, 502)), 20),
      )
    groupReplies.push(fail, fail)
    const { user } = await renderHome()
    // Past the frames and the exit animation in which sonner drops a dismissed id.
    const shown = async () => {
      await act(() => new Promise((resolve) => setTimeout(resolve, 400)))
      return document.querySelectorAll('[data-sonner-toast][data-removed="false"]').length
    }
    await user.click(powerButton('Teto'))
    expect(await shown()).toBe(1)
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(commandCalls()).toHaveLength(2)
    expect(await shown()).toBe(1)
  })

  it('opening and closing the sheet of a mixed group sends nothing', async () => {
    withGroupState()
    const { user } = await renderHome()
    await openLight('Teto')
    expect(sheet().getByRole('button', { name: /brilhos diferentes/ })).toBeTruthy()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await act(() => new Promise((resolve) => setTimeout(resolve, 400))) // past the debounce
    expect(commandCalls()).toEqual([])
  })
})

describe('optimistic state vs SSE', () => {
  it('pending edits win for their fields; SSE wins for the others and after settling', async () => {
    let release: (response: Response) => void = () => {}
    lampReplies.push(() => new Promise<Response>((resolve) => (release = resolve)))
    const { user } = await renderHome()
    await openLight('Teto')
    sheetSlider('Brilho').focus()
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

  it('the card behind the sheet shows the optimistic state too', async () => {
    desktop = true
    lampReplies.push(() => new Promise<Response>(() => {}))
    const { user } = await renderHome()
    await openLight('Teto')
    sheetSlider('Brilho').focus()
    await user.keyboard('{End}')
    expect(within(card('Teto')).getByText('Atividade')).toBeTruthy()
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

  it('desktop: after closing a sheet, the back gesture from the editor returns to the plain Home', async () => {
    desktop = true
    const { user } = await renderHome()
    await openLight('Teto')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(openKey()).toBeNull())
    await user.click(
      within(screen.getByRole('navigation', { name: 'Principal' })).getByRole('button', {
        name: 'Configuração',
      }),
    )
    await editorBox()
    act(() => window.history.back())
    expect(await screen.findByRole('heading', { name: 'Casa' })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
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

  it('opening a light after the editor still pushes its own entry', async () => {
    const { user } = await renderHome()
    await user.click(within(screen.getByRole('main')).getByRole('button', { name: 'Configuração' }))
    await editorBox()
    await user.click(screen.getByRole('button', { name: 'Voltar' }))
    await screen.findByRole('heading', { name: 'Casa' })
    const push = vi.spyOn(window.history, 'pushState')
    await openLight('Teto')
    expect(push).toHaveBeenCalledWith({ light: 'lamp:teto' }, '')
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

describe('importing again from the configuration screen', () => {
  const popTo = (state: unknown) =>
    act(() => {
      window.history.replaceState(state, '')
      window.dispatchEvent(new PopStateEvent('popstate', { state }))
    })
  const yaml = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Editor de YAML' })
  const device = {
    id: 'bf-filamento',
    name: 'Filamento',
    ip: null,
    version: null,
    created_at: '2026-12-28T00:00:00Z',
  }
  const imported = () =>
    json({ imported: [device], updated: [], skipped: [], initial_config: 'exists' })

  /** From the Home to the import form, leaving an unsynced draft behind. */
  async function openImport() {
    const { user } = await renderHome()
    await user.click(within(screen.getByRole('main')).getByRole('button', { name: 'Configuração' }))
    await screen.findByText('Todas as lâmpadas estão em um cômodo.')
    fireEvent.change(yaml(), { target: { value: `${configText}# rascunho\n` } })
    await user.click(screen.getByRole('button', { name: 'Importar da Tuya Cloud' }))
    await screen.findByLabelText('Access ID')
    return user
  }

  async function submit(user: ReturnType<typeof userEvent.setup>) {
    await user.type(screen.getByLabelText('Access ID'), 'id')
    await user.type(screen.getByLabelText('Access Secret'), 'secret')
    await user.selectOptions(screen.getByLabelText('Região'), 'us')
    await user.click(screen.getByRole('button', { name: 'Importar lâmpadas' }))
  }

  it('imports, comes back to the draft and lists the new lamp as unassigned', async () => {
    importReply = () => {
      unassigned = [device.id]
      return imported()
    }
    const user = await openImport()
    expect(window.history.state).toEqual({ view: 'import' })
    await submit(user)
    expect(await screen.findByText('1 lâmpada importada')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Ir para a casa' })).toBeNull()

    const back = vi
      .spyOn(window.history, 'back')
      .mockImplementation(() => popTo({ view: 'config' }))
    await user.click(screen.getByRole('button', { name: 'Voltar à configuração' }))
    expect(back).toHaveBeenCalledTimes(1)
    back.mockRestore()
    expect(await screen.findByText(device.id)).toBeTruthy()
    expect(yaml().value).toContain('# rascunho')
    expect(screen.getByText('Alterado')).toBeTruthy()
  })

  it('leaving while it runs still lists the new lamp when the answer comes', async () => {
    let answer!: (response: Response) => void
    importReply = () => new Promise((resolve) => (answer = resolve))
    const user = await openImport()
    await submit(user)
    popTo({ view: 'config' })
    expect(screen.getByText('Todas as lâmpadas estão em um cômodo.')).toBeTruthy()
    unassigned = [device.id]
    await act(async () => answer(imported()))
    expect(await screen.findByText(device.id)).toBeTruthy()
  })

  it('lists the new lamp even when the draft does not parse', async () => {
    const reply = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input) === '/api/config/validate' && String(init?.body).includes('# rascunho'))
        return json({ valid: false, issues: [{ message: 'quebrado' }], unassigned: [] })
      return reply(input, init)
    })
    importReply = () => {
      unassigned = [device.id]
      return imported()
    }
    const user = await openImport()
    await submit(user)
    await screen.findByText('1 lâmpada importada')
    popTo({ view: 'config' })
    expect(await screen.findByText(device.id)).toBeTruthy()
    expect(yaml().value).toContain('# rascunho')
    expect(screen.queryByText('quebrado')).toBeNull()
  })

  it('opened from a reload, Voltar goes to the configuration without leaving the app', async () => {
    window.history.replaceState({ view: 'import' }, '')
    const back = vi.spyOn(window.history, 'back')
    render(<App now={() => NOW} />)
    await screen.findByLabelText('Access ID')
    await userEvent.click(screen.getByRole('button', { name: 'Voltar' }))
    expect(back).not.toHaveBeenCalled()
    back.mockRestore()
    expect(window.history.state).toEqual({ view: 'config' })
    expect(await screen.findByRole('textbox', { name: 'Editor de YAML' })).toBeTruthy()
  })

  it('offers no manual registration, which exists only in the first setup', async () => {
    importReply = () => json({ imported: [], updated: [], skipped: [], initial_config: 'skipped' })
    const user = await openImport()
    await submit(user)
    expect(await screen.findByRole('button', { name: 'Voltar à configuração' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Cadastrar manualmente' })).toBeNull()
  })
})

describe('Home loading skeleton', () => {
  it('header and room placeholders, busy, no rooms yet', async () => {
    stateReply = deferred().reply
    render(<App now={() => NOW} />)
    // Past the gate (its checking skeleton looks the same): the Home's own skeleton.
    await homeMounted()
    const main = screen.getByRole('main', { name: 'Carregando a casa' })
    expect(main.getAttribute('aria-busy')).toBe('true')
    expect(main.querySelectorAll('[data-skeleton="card"]').length).toBeGreaterThan(0)
    expect(screen.queryByRole('heading', { name: 'Casa' })).toBeNull()
  })

  it('cards, header, room headers and caption match Paper', async () => {
    stateReply = deferred().reply
    render(<App now={() => NOW} />)
    await homeMounted()
    const main = screen.getByRole('main', { name: 'Carregando a casa' })
    // Two rooms with a card each: stacked on mobile, side by side on desktop.
    const cards = [...main.querySelectorAll<HTMLElement>('[data-skeleton="card"]')]
    expect(cards).toHaveLength(2)
    const [first, second] = cards.map((card) => card.closest('[data-skeleton="room"]')!)
    expect(first).not.toBe(second)
    expect(first!.parentElement).toBe(second!.parentElement)
    expect(first!.parentElement!.className).toMatch(/lg:grid-cols-2/)
    for (const el of cards) {
      expect(el.className).toMatch(/gap-5/)
      expect(el.className).toMatch(/rounded-lg/)
      expect(el.className).toMatch(/bg-surface/)
      expect(el.querySelectorAll('.size-11.rounded-full')).toHaveLength(2)
      expect(el.querySelector('.h-7.w-full.rounded-pill')).toBeTruthy()
    }
    const header = main.querySelector<HTMLElement>('[data-skeleton="header"]')!
    expect(header.className).toMatch(/gap-3/)
    expect(header.className).toMatch(/pt-\[30px\]/)
    expect(header.className).toMatch(/pb-7/)
    const [date, title, summary] = [...header.children] as HTMLElement[]
    expect(date!.className).toMatch(/h-\[13px\] w-\[150px\] rounded-\[8px\]/)
    expect(title!.className).toMatch(/h-\[30px\] w-24 rounded-\[10px\]/)
    expect(summary!.className).toMatch(/h-3\.5 w-\[180px\] rounded-\[8px\]/)
    const roomHeads = [...main.querySelectorAll<HTMLElement>('[data-skeleton="room-header"]')]
    expect(roomHeads).toHaveLength(2)
    expect(roomHeads[0]!.querySelector('.w-\\[72px\\].h-\\[18px\\]')).toBeTruthy()
    expect(roomHeads[0]!.querySelector('.w-\\[110px\\].h-\\[13px\\]')).toBeTruthy()
    expect(roomHeads[1]!.querySelector('.w-16.h-\\[18px\\]')).toBeTruthy()
    expect(roomHeads[1]!.querySelector('.w-24.h-\\[13px\\]')).toBeTruthy()
    const caption = screen.getByText('Buscando suas lâmpadas na rede…')
    expect(caption.className).toMatch(/text-center/)
    expect(caption.className).toMatch(/text-caption leading-4 text-muted/)
    expect(caption.parentElement!.className).toMatch(/px-6 pt-3/)
  })

  it('desktop: no top-bar status until the state loads', async () => {
    desktop = true
    const { reply, release } = deferred()
    stateReply = reply
    render(<App now={() => NOW} />)
    await homeMounted()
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

  it('desktop: the error card with the top bar', async () => {
    desktop = true
    stateReply = () => json({ detail: 'config not found' }, 404)
    render(<App now={() => NOW} />)
    expect(await screen.findByRole('heading', { name: 'Ainda não há configuração' })).toBeTruthy()
    expect(topBarEl()).toBeTruthy()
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

  it('an open sheet falls back to the 404 screen and its history entry is cleared', async () => {
    await renderHome()
    await openLight('Teto')
    expect(openKey()).toBe('lamp:teto')
    stateReply = () => json({ detail: 'config not found' }, 404)
    act(() => sourceOf().emit('resync', {}))
    expect(await screen.findByRole('heading', { name: 'Ainda não há configuração' })).toBeTruthy()
    await waitFor(() => expect(openKey()).toBeNull())
    // Back with a config, the sheet does not reopen by itself.
    stateReply = null
    act(() => sourceOf().emit('config.reloaded', { at: '2026-12-20T10:00:00Z' }))
    expect(await screen.findByRole('region', { name: 'Sala' })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('desktop: an open sheet falls back to the 422 screen', async () => {
    desktop = true
    await renderHome()
    await openLight('Teto')
    expect(screen.getByRole('dialog')).toBeTruthy()
    stateReply = () => json(report({ message: 'bad slug', line: 2 }), 422)
    act(() => sourceOf().emit('resync', {}))
    expect(await screen.findByRole('heading', { name: 'A configuração tem erros' })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(openKey()).toBeNull())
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
    expect(status.closest('[inert]')).toBeNull()
    expect((powerButton('Teto') as HTMLButtonElement).disabled).toBe(false)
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
