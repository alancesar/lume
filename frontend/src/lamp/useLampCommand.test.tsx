import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Lamp } from '@/api/types'
import type { ErrorToastOptions } from '@/components/ui/toast'
import { dismissToast, showErrorToast } from '@/components/ui/toast'
import type { RequestTicket } from '@/home/useHomeState'
import { COMMAND_DEBOUNCE_MS, useLampCommand } from './useLampCommand'

vi.mock('@/components/ui/toast', () => ({ showErrorToast: vi.fn(), dismissToast: vi.fn() }))

const teto: Lamp = {
  id: 'teto',
  name: 'Teto',
  online: true,
  power: true,
  brightness: 50,
  color_temp: 50,
  color: null,
  mode: 'white',
  supports_color: true,
  last_color: null,
}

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
    replaceRoom: () => {},
    replaceLamp: (lamp: Lamp) => ticket.replaced.push(lamp),
    done: () => {
      ticket.done = true
    },
  }
}

function setup() {
  return renderHook(() => useLampCommand({ beginRequest, refetch }))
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
    await reply(json({ ...teto, brightness: 25 }))
    expect(sent.map((s) => s.body)).toEqual([{ brightness: 25 }, { brightness: 100 }])
  })

  it('lamps are independent', async () => {
    const { result } = setup()
    act(() => {
      result.current.edit(teto, { brightness: 25 })
      result.current.edit({ ...teto, id: 'abajur', name: 'Abajur' }, { brightness: 1 })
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
    expect(result.current.overlays.teto).toEqual({ brightness: 25 })
    await tick()
    expect(result.current.overlays.teto).toEqual({ brightness: 25 })
    act(() => result.current.edit(teto, { color_temp: 100 }))
    expect(result.current.overlays.teto).toEqual({ brightness: 25, color_temp: 100 })
  })

  it('on success applies the response through the ticket and keeps only newer edits', async () => {
    const { result } = setup()
    act(() => result.current.edit(teto, { brightness: 25 }))
    await tick()
    act(() => result.current.edit(teto, { color_temp: 0 }))
    const confirmed = { ...teto, brightness: 25 }
    await reply(json(confirmed))
    expect(tickets[0]).toEqual({ replaced: [confirmed], done: true })
    expect(result.current.overlays.teto).toEqual({ color_temp: 0 })
    // The newer edit still waits for its own debounce.
    expect(sent).toHaveLength(1)
    await tick()
    expect(sent.map((s) => s.body)).toEqual([{ brightness: 25 }, { color_temp: 0 }])
    await reply(json({ ...confirmed, color_temp: 0 }))
    expect(result.current.overlays.teto).toBeUndefined()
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
    expect(result.current.overlays.teto).toBeUndefined()
    expect(toastMock).toHaveBeenCalledTimes(1)
    const toast = lastToast()
    expect(toast).toMatchObject({ id: 'teto', title, message })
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
      id: 'teto',
      title: 'Sem conexão com o Smarthouse',
      message: 'Voltou ao ajuste anterior.',
      action: { label: 'Tentar de novo' },
    })
    expect(result.current.overlays.teto).toBeUndefined()
  })

  it('timeout (10 s): the 502 copy "não respondeu", with retry, not "Sem conexão"', async () => {
    const { result } = setup()
    act(() => result.current.edit(teto, { brightness: 25 }))
    await tick()
    expect(sent).toHaveLength(1)
    await tick(10_000)
    expect(lastToast()).toMatchObject({
      id: 'teto',
      title: 'Teto não respondeu',
      message: 'Voltou ao ajuste anterior.',
      action: { label: 'Tentar de novo' },
    })
    expect(result.current.overlays.teto).toBeUndefined()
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
    expect(result.current.overlays.teto).toEqual({ brightness: 25, color_temp: 0 })
    await tick(0)
    expect(sent.map((s) => s.body)).toEqual([
      { brightness: 25, color_temp: 0 },
      { brightness: 25, color_temp: 0 },
    ])
  })

  it('uses one toast per lamp (sonner id = lamp id)', async () => {
    const { result } = setup()
    for (let i = 0; i < 2; i++) {
      act(() => result.current.edit(teto, { brightness: 25 }))
      await tick()
      await reply(json({ detail: 'lamp command failed' }, 502))
    }
    expect(toastMock.mock.calls.map(([options]) => options.id)).toEqual(['teto', 'teto'])
  })

  it('an edit made after the error (toast up) is not lost: it starts a new debounce', async () => {
    const { result } = setup()
    act(() => result.current.edit(teto, { brightness: 25 }))
    await tick()
    await reply(json({ detail: 'lamp command failed' }, 502))
    act(() => result.current.edit(teto, { brightness: 75 }))
    expect(result.current.overlays.teto).toEqual({ brightness: 75 })
    await tick(COMMAND_DEBOUNCE_MS - 1)
    expect(sent).toHaveLength(1)
    await tick(1)
    expect(sent.map((s) => s.body)).toEqual([{ brightness: 25 }, { brightness: 75 }])
  })
})

describe('off lamp', () => {
  it('still sends brightness and temperature edits (the backend keeps them)', async () => {
    const { result } = setup()
    const off = { ...teto, power: false }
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
    expect(dismissMock).toHaveBeenCalledWith('teto')
  })

  it('a 200 for the lamp dismisses its error toast', async () => {
    const { result } = setup()
    act(() => result.current.edit(teto, { brightness: 25 }))
    await tick()
    dismissMock.mockClear()
    await reply(json({ ...teto, brightness: 25 }))
    expect(dismissMock).toHaveBeenCalledWith('teto')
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
    await reply(json({ ...teto, brightness: 25 }))
    expect(sent).toHaveLength(1)
  })
})
