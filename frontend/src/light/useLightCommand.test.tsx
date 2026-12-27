import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GroupCommandResult, Lamp } from '@/api/types'
import type { ErrorToastOptions } from '@/components/ui/toast'
import { dismissToast, showErrorToast } from '@/components/ui/toast'
import type { RequestTicket } from '@/home/useHomeState'
import { lampLight, type Light } from './light'
import { COMMAND_DEBOUNCE_MS, useLightCommand } from './useLightCommand'

vi.mock('@/components/ui/toast', () => ({ showErrorToast: vi.fn(), dismissToast: vi.fn() }))

const lamp: Lamp = {
  id: 'teto',
  name: 'Teto',
  online: true,
  power: true,
  brightness: 50,
  color_temp: 50,
  color: null,
  mode: 'white',
  supports_color: true,
  supports_color_temp: true,
  last_color: null,
}
const teto = lampLight(lamp)

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

interface Pending {
  url: string
  body: unknown
  resolve: (response: Response) => void
  reject: (error: unknown) => void
}

let pending: Pending[]
let sent: { url: string; body: unknown }[]
let tickets: { replaced: Lamp[]; done: boolean }[]
let refetch: ReturnType<typeof vi.fn<() => void>>
const toastMock = vi.mocked(showErrorToast)
const dismissMock = vi.mocked(dismissToast)

function beginRequest(): RequestTicket {
  const ticket = { replaced: [] as Lamp[], done: false }
  tickets.push(ticket)
  return {
    replaceLamps: (lamps: Lamp[]) => ticket.replaced.push(...lamps),
    done: () => {
      ticket.done = true
    },
  }
}

function setup() {
  return renderHook(() => useLightCommand({ beginRequest, refetch }))
}

async function tick(ms = COMMAND_DEBOUNCE_MS) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

async function reply(response: Response | Error) {
  const next = pending.shift()
  if (!next) throw new Error('no request pending')
  await act(async () => {
    if (response instanceof Error) next.reject(response)
    else next.resolve(response)
    await vi.advanceTimersByTimeAsync(0)
  })
}

function lastToast(): ErrorToastOptions & { id?: string } {
  const call = toastMock.mock.calls.at(-1)
  if (!call) throw new Error('no toast')
  return call[0]
}

beforeEach(() => {
  vi.useFakeTimers()
  pending = []
  sent = []
  tickets = []
  refetch = vi.fn<() => void>()
  toastMock.mockReset()
  dismissMock.mockReset()
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>((input, init) => {
      const entry = { url: String(input), body: JSON.parse(String(init?.body)) as unknown }
      sent.push(entry)
      return new Promise<Response>((resolve, reject) => pending.push({ ...entry, resolve, reject }))
    }),
  )
})

afterEach(() => {
  vi.useRealTimers()
})

describe('debounce and coalescing', () => {
  it(`waits ${COMMAND_DEBOUNCE_MS} ms after the last change (trailing) and sends one command`, async () => {
    const { result } = setup()
    act(() => result.current.edit(teto, { brightness: 25 }))
    await tick(COMMAND_DEBOUNCE_MS - 50)
    act(() => result.current.edit(teto, { brightness: 75 }))
    await tick(COMMAND_DEBOUNCE_MS - 1)
    expect(sent).toEqual([])
    await tick(1)
    expect(sent).toEqual([{ url: '/api/lamps/teto/command', body: { brightness: 75 } }])
  })

  it('sends only the changed fields, merged', async () => {
    const { result } = setup()
    act(() => {
      result.current.edit(teto, { brightness: 1 })
      result.current.edit(teto, { color_temp: 0 })
    })
    await tick()
    expect(sent.map((s) => s.body)).toEqual([{ brightness: 1, color_temp: 0 }])
  })

  it('never sends color with color_temp (ADR-09): the last one wins', async () => {
    const { result } = setup()
    act(() => {
      result.current.edit(teto, { color: { h: 10, s: 20 } })
      result.current.edit(teto, { color_temp: 25 })
    })
    await tick()
    expect(sent.map((s) => s.body)).toEqual([{ color_temp: 25 }])
  })

  it('power is sent at once, with the edits waiting for the debounce', async () => {
    const { result } = setup()
    act(() => {
      result.current.edit(teto, { brightness: 25 })
      result.current.edit(teto, { power: false })
    })
    await tick(0)
    expect(sent.map((s) => s.body)).toEqual([{ brightness: 25, power: false }])
    await tick()
    expect(sent).toHaveLength(1)
  })

  it('keeps at most one command in flight per lamp; edits meanwhile go next, coalesced', async () => {
    const { result } = setup()
    act(() => result.current.edit(teto, { brightness: 25 }))
    await tick()
    act(() => result.current.edit(teto, { brightness: 50 }))
    await tick()
    act(() => result.current.edit(teto, { brightness: 100 }))
    await tick()
    expect(sent).toHaveLength(1)
    await reply(json({ ...lamp, brightness: 25 }))
    expect(sent.map((s) => s.body)).toEqual([{ brightness: 25 }, { brightness: 100 }])
  })

  it('lamps are independent', async () => {
    const { result } = setup()
    act(() => {
      result.current.edit(teto, { brightness: 25 })
      result.current.edit(lampLight({ ...lamp, id: 'abajur', name: 'Abajur' }), { brightness: 1 })
    })
    await tick()
    expect(sent.map((s) => s.url).sort()).toEqual([
      '/api/lamps/abajur/command',
      '/api/lamps/teto/command',
    ])
  })
})

describe('optimistic overlay', () => {
  it('shows the edit at once and keeps it while the command is in flight', async () => {
    const { result } = setup()
    act(() => result.current.edit(teto, { brightness: 25 }))
    expect(result.current.overlays['lamp:teto']).toEqual({ brightness: 25 })
    await tick()
    expect(result.current.overlays['lamp:teto']).toEqual({ brightness: 25 })
    act(() => result.current.edit(teto, { color_temp: 100 }))
    expect(result.current.overlays['lamp:teto']).toEqual({ brightness: 25, color_temp: 100 })
  })

  it('on success applies the response through the ticket and keeps only newer edits', async () => {
    const { result } = setup()
    act(() => result.current.edit(teto, { brightness: 25 }))
    await tick()
    act(() => result.current.edit(teto, { color_temp: 0 }))
    const confirmed = { ...lamp, brightness: 25 }
    await reply(json(confirmed))
    expect(tickets[0]).toEqual({ replaced: [confirmed], done: true })
    expect(result.current.overlays['lamp:teto']).toEqual({ color_temp: 0 })
    // The newer edit still waits for its own debounce.
    expect(sent).toHaveLength(1)
    await tick()
    expect(sent.map((s) => s.body)).toEqual([{ brightness: 25 }, { color_temp: 0 }])
    await reply(json({ ...confirmed, color_temp: 0 }))
    expect(result.current.overlays['lamp:teto']).toBeUndefined()
  })
})

describe('rollback and toasts', () => {
  it.each([
    [
      502,
      { detail: 'lamp command failed' },
      'Teto não respondeu',
      'Voltou ao ajuste anterior.',
      true,
      false,
    ],
    [
      503,
      { detail: 'no state store' },
      'Teto não respondeu',
      'Voltou ao ajuste anterior.',
      true,
      false,
    ],
    [
      409,
      { detail: 'lamp offline' },
      'Teto ficou offline',
      'Voltou ao ajuste anterior. Tentando reconectar.',
      false,
      true,
    ],
    [
      422,
      {
        valid: false,
        issues: [{ path: [], message: 'bad', line: null, column: null }],
        unassigned: [],
      },
      'Ajuste não aceito',
      'Teto continua como estava.',
      false,
      false,
    ],
    [
      404,
      { detail: 'lamp not found' },
      'Ajuste não aceito',
      'Teto continua como estava.',
      false,
      true,
    ],
  ])('%i: rolls back, then toasts', async (status, body, title, message, retry, refetches) => {
    const { result } = setup()
    act(() => result.current.edit(teto, { brightness: 25 }))
    await tick()
    act(() => result.current.edit(teto, { brightness: 100 }))
    await reply(json(body, status))
    expect(result.current.overlays['lamp:teto']).toBeUndefined()
    expect(toastMock).toHaveBeenCalledTimes(1)
    const toast = lastToast()
    expect(toast).toMatchObject({ id: 'lamp:teto', title, message })
    expect(Boolean(toast.action)).toBe(retry)
    if (retry) expect(toast.action?.label).toBe('Tentar de novo')
    expect(refetch).toHaveBeenCalledTimes(refetches ? 1 : 0)
    expect(tickets[0]!.done).toBe(true)
    // The queued edit was dropped with the rollback: nothing else is sent.
    await tick()
    expect(sent).toHaveLength(1)
  })

  it('network error: "Sem conexão com o Smarthouse" with retry', async () => {
    const { result } = setup()
    act(() => result.current.edit(teto, { brightness: 25 }))
    await tick()
    await reply(new TypeError('Failed to fetch'))
    expect(lastToast()).toMatchObject({
      id: 'lamp:teto',
      title: 'Sem conexão com o Smarthouse',
      message: 'Voltou ao ajuste anterior.',
      action: { label: 'Tentar de novo' },
    })
    expect(result.current.overlays['lamp:teto']).toBeUndefined()
  })

  it('timeout (10 s): the 502 copy "não respondeu", with retry, not "Sem conexão"', async () => {
    const { result } = setup()
    act(() => result.current.edit(teto, { brightness: 25 }))
    await tick()
    expect(sent).toHaveLength(1)
    await tick(10_000)
    expect(lastToast()).toMatchObject({
      id: 'lamp:teto',
      title: 'Teto não respondeu',
      message: 'Voltou ao ajuste anterior.',
      action: { label: 'Tentar de novo' },
    })
    expect(result.current.overlays['lamp:teto']).toBeUndefined()
    expect(tickets[0]!.done).toBe(true)
  })

  it('retry resends the failed fields at once, optimistically', async () => {
    const { result } = setup()
    act(() => result.current.edit(teto, { brightness: 25, color_temp: 0 }))
    await tick()
    await reply(json({ detail: 'lamp command failed' }, 502))
    act(() => {
      lastToast().action!.onClick()
    })
    expect(result.current.overlays['lamp:teto']).toEqual({ brightness: 25, color_temp: 0 })
    await tick(0)
    expect(sent.map((s) => s.body)).toEqual([
      { brightness: 25, color_temp: 0 },
      { brightness: 25, color_temp: 0 },
    ])
  })

  it('uses one toast per lamp (sonner id = light key)', async () => {
    const { result } = setup()
    for (let i = 0; i < 2; i++) {
      act(() => result.current.edit(teto, { brightness: 25 }))
      await tick()
      await reply(json({ detail: 'lamp command failed' }, 502))
    }
    expect(toastMock.mock.calls.map(([options]) => options.id)).toEqual(['lamp:teto', 'lamp:teto'])
  })

  it('an edit made after the error (toast up) is not lost: it starts a new debounce', async () => {
    const { result } = setup()
    act(() => result.current.edit(teto, { brightness: 25 }))
    await tick()
    await reply(json({ detail: 'lamp command failed' }, 502))
    act(() => result.current.edit(teto, { brightness: 75 }))
    expect(result.current.overlays['lamp:teto']).toEqual({ brightness: 75 })
    await tick(COMMAND_DEBOUNCE_MS - 1)
    expect(sent).toHaveLength(1)
    await tick(1)
    expect(sent.map((s) => s.body)).toEqual([{ brightness: 25 }, { brightness: 75 }])
  })
})

describe('off lamp', () => {
  it('still sends brightness and temperature edits (the backend keeps them)', async () => {
    const { result } = setup()
    const off = lampLight({ ...lamp, power: false })
    act(() => {
      result.current.edit(off, { brightness: 100 })
      result.current.edit(off, { color_temp: 75 })
    })
    await tick()
    expect(sent.map((s) => s.body)).toEqual([{ brightness: 100, color_temp: 75 }])
  })
})

describe('stale error toasts', () => {
  it('a later edit dismisses the lamp error toast', async () => {
    const { result } = setup()
    act(() => result.current.edit(teto, { brightness: 25 }))
    await tick()
    dismissMock.mockClear()
    await reply(json({ detail: 'lamp command failed' }, 502))
    // A failure keeps its toast up.
    expect(dismissMock).not.toHaveBeenCalled()
    act(() => result.current.edit(teto, { brightness: 75 }))
    expect(dismissMock).toHaveBeenCalledWith('lamp:teto')
  })

  it('a 200 for the lamp dismisses its error toast', async () => {
    const { result } = setup()
    act(() => result.current.edit(teto, { brightness: 25 }))
    await tick()
    dismissMock.mockClear()
    await reply(json({ ...lamp, brightness: 25 }))
    expect(dismissMock).toHaveBeenCalledWith('lamp:teto')
  })
})

describe('unmount', () => {
  it('nothing runs or toasts after unmount', async () => {
    const { result, unmount } = setup()
    act(() => result.current.edit(teto, { brightness: 25 }))
    await tick()
    act(() => result.current.edit(teto, { brightness: 75 }))
    await tick() // the debounce ran while in flight: the edit waits for the reply
    unmount()
    await reply(json({ detail: 'lamp command failed' }, 502))
    expect(toastMock).not.toHaveBeenCalled()
    expect(refetch).not.toHaveBeenCalled()
    expect(sent).toHaveLength(1)
  })

  it('no chained command after unmount on success', async () => {
    const { result, unmount } = setup()
    act(() => result.current.edit(teto, { brightness: 25 }))
    await tick()
    act(() => result.current.edit(teto, { brightness: 75 }))
    await tick()
    unmount()
    await reply(json({ ...lamp, brightness: 25 }))
    expect(sent).toHaveLength(1)
  })
})

describe('groups', () => {
  const estante: Lamp = { ...lamp, id: 'estante', name: 'Spot da estante' }
  const janela: Lamp = { ...lamp, id: 'janela', name: 'Spot da janela' }
  const spots: Light = {
    kind: 'group',
    key: 'group:teto',
    id: 'teto',
    name: 'Teto',
    lamps: [lamp, estante, janela],
  }
  const answer = (patch: Partial<GroupCommandResult> = {}) =>
    json({
      group: { id: 'teto', name: 'Teto', lamps: ['teto', 'estante', 'janela'] },
      lamps: spots.lamps,
      skipped_offline: [],
      failed: [],
      ...patch,
    })

  async function send(light = spots) {
    const view = setup()
    act(() => view.result.current.edit(light, { brightness: 25 }))
    await tick()
    return view
  }

  it('sends one request for the whole group and applies every lamp of the answer', async () => {
    const { result } = await send()
    expect(sent).toEqual([{ url: '/api/groups/teto/command', body: { brightness: 25 } }])
    expect(result.current.overlays['group:teto']).toEqual({ brightness: 25 })
    const lamps = spots.lamps.map((l) => ({ ...l, brightness: 25 }))
    await reply(answer({ lamps }))
    expect(tickets[0]).toEqual({ replaced: lamps, done: true })
    expect(result.current.overlays).toEqual({})
    expect(toastMock).not.toHaveBeenCalled()
  })

  it('a group and a lamp with the same id are independent', async () => {
    const { result } = setup()
    act(() => {
      result.current.edit(spots, { brightness: 25 })
      result.current.edit(teto, { brightness: 1 })
    })
    await tick()
    expect(sent.map((s) => s.url)).toEqual(['/api/groups/teto/command', '/api/lamps/teto/command'])
  })

  it('partial failure: keeps the lamps that changed and names the one that did not', async () => {
    await send()
    const lamps = [{ ...lamp, brightness: 25 }, estante, { ...janela, brightness: 25 }]
    await reply(answer({ lamps, failed: ['estante'] }))
    expect(tickets[0]!.replaced).toEqual(lamps)
    expect(lastToast()).toEqual({
      id: 'group:teto',
      title: 'Spot da estante não respondeu',
      message: 'Teto: as outras lâmpadas mudaram.',
    })
  })

  it('partial failure of several lamps, found offline included, in the group order', async () => {
    await send()
    await reply(answer({ failed: ['janela'], skipped_offline: ['estante'] }))
    expect(lastToast()).toEqual({
      id: 'group:teto',
      title: '2 lâmpadas do grupo Teto não responderam',
      message: 'Spot da estante e Spot da janela continuam como estavam.',
    })
  })

  it('a lamp already offline is not a failure', async () => {
    await send({ ...spots, lamps: [lamp, estante, { ...janela, online: false }] })
    await reply(answer({ skipped_offline: ['janela'] }))
    expect(toastMock).not.toHaveBeenCalled()
  })

  it.each([
    [502, 'group command failed', 'Teto não respondeu'],
    [409, 'group offline', 'Teto ficou offline'],
  ])('%i: rolls back, refetches and offers to try again', async (status, detail, title) => {
    const { result } = await send()
    await reply(json({ detail }, status))
    expect(result.current.overlays).toEqual({})
    expect(refetch).toHaveBeenCalledTimes(1)
    expect(lastToast()).toMatchObject({
      id: 'group:teto',
      title,
      message: 'Voltou ao ajuste anterior.',
      action: { label: 'Tentar de novo' },
    })
    act(() => {
      lastToast().action!.onClick()
    })
    await tick(0)
    expect(sent.map((s) => s.body)).toEqual([{ brightness: 25 }, { brightness: 25 }])
  })
})
