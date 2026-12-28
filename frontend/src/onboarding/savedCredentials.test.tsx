// "Lembrar credenciais" (Paper: Onboarding / 2 Lembrar, 2 Salvas): the server
// keeps the Tuya Cloud credentials (ADR-17) and the step imports without asking.

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CloudImportResult, SavedCredentialsStatus } from '../api/types'
import { hang } from '../test/hang'
import { CloudImport } from './CloudImport'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const REJECTED = {
  valid: false,
  issues: [{ path: [], message: 'x', line: null, column: null }],
  unassigned: [],
}
const RESULT: CloudImportResult = {
  imported: [],
  updated: [],
  skipped: [{ id: 'd1', name: 'Teto', reason: 'exists' }],
  initial_config: 'exists',
}
const NOTHING_FOUND: CloudImportResult = { ...RESULT, skipped: [], initial_config: 'skipped' }

type Reply = (init?: RequestInit) => Response | Promise<Response>
let status: SavedCredentialsStatus
let replies: Record<string, Reply>
const fetchMock = vi.fn<typeof fetch>()
let onBack: ReturnType<typeof vi.fn<() => void>>

const calls = (key: string) =>
  fetchMock.mock.calls.filter(([url, init]) => `${init?.method} ${String(url)}` === key)
const SAVED = 'POST /api/onboarding/import/saved'
const TYPED = 'POST /api/onboarding/import'
const FORGET = 'DELETE /api/onboarding/credentials'

beforeEach(() => {
  status = { saved: true, region: 'us' }
  replies = {
    'GET /api/onboarding/credentials': () => json(status),
    [SAVED]: () => json(RESULT),
    [TYPED]: () => json(RESULT),
    [FORGET]: () => new Response(null, { status: 204 }),
  }
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (url, init) => replies[`${init?.method} ${url}`]!(init))
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  onBack = vi.fn<() => void>()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const start = () => render(<CloudImport onBack={onBack} onDone={() => {}} />)
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const savedView = () => screen.findByRole('heading', { level: 2, name: 'Credenciais salvas' })
const checkbox = () => screen.getByRole<HTMLInputElement>('checkbox')

async function fill() {
  await userEvent.type(await screen.findByLabelText('Access ID'), 'my-id')
  await userEvent.type(screen.getByLabelText('Access Secret'), 'my-secret')
  await userEvent.selectOptions(screen.getByLabelText('Região'), 'eu')
}

const sentBody = (key: string) => JSON.parse(String(calls(key).at(-1)![1]?.body)) as unknown

describe('asking to remember', () => {
  beforeEach(() => {
    status = { saved: false, region: null }
  })

  it('is off by default; ticking it sends remember and changes the note', async () => {
    start()
    await fill()
    expect(checkbox().checked).toBe(false)
    expect(screen.getByText(/O ID e o Secret não são salvos/)).toBeTruthy()

    await userEvent.click(screen.getByText('Lembrar credenciais'))
    expect(checkbox().checked).toBe(true)
    expect(screen.queryByText(/O ID e o Secret não são salvos/)).toBeNull()
    expect(
      screen.getByText(
        'O ID e o Secret ficam salvos neste servidor, criptografados. Quem copiar a pasta de dados inteira também terá acesso ao seu projeto na Tuya Cloud.',
      ),
    ).toBeTruthy()
    await userEvent.click(button('Importar lâmpadas'))
    expect(sentBody(TYPED)).toStrictEqual({
      access_id: 'my-id',
      secret: 'my-secret',
      region: 'eu',
      remember: true,
    })
  })

  it('cannot be changed while importing', async () => {
    replies[TYPED] = (init) => hang(init)
    start()
    await fill()
    await userEvent.click(button('Importar lâmpadas'))
    expect(checkbox().disabled).toBe(true)
  })

  it('a failed check for saved credentials shows the form', async () => {
    replies['GET /api/onboarding/credentials'] = () => json({ detail: 'x' }, 503)
    start()
    expect(await screen.findByLabelText('Access ID')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('with saved credentials', () => {
  it('shows neither the form nor the saved view until the server answers', async () => {
    replies['GET /api/onboarding/credentials'] = (init) => hang(init)
    start()
    expect(screen.getByRole('status', { name: 'Verificando credenciais salvas' })).toBeTruthy()
    expect(screen.queryByLabelText('Access ID')).toBeNull()
    await userEvent.click(button('Voltar'))
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('shows the region and imports with one tap, sending no credential', async () => {
    start()
    await savedView()
    expect(screen.getByText('Região: Américas (Oeste)')).toBeTruthy()
    expect(screen.queryByLabelText('Access ID')).toBeNull()
    await userEvent.click(button('Importar lâmpadas'))
    expect(await screen.findByText('Nenhuma lâmpada nova')).toBeTruthy()
    expect(calls(SAVED)).toHaveLength(1)
    expect(calls(SAVED)[0]![1]?.body).toBeUndefined()
    expect(calls(TYPED)).toHaveLength(0)
  })

  it('while importing, the other actions are off and a second tap sends nothing', async () => {
    replies[SAVED] = (init) => hang(init)
    start()
    await savedView()
    await userEvent.click(button('Importar lâmpadas'))
    const busy = button('Importando lâmpadas…')
    expect(busy.getAttribute('aria-busy')).toBe('true')
    for (const name of ['Voltar', 'Usar outras credenciais', 'Esquecer credenciais']) {
      expect(button(name).disabled).toBe(true)
    }
    await userEvent.click(busy)
    expect(calls(SAVED)).toHaveLength(1)
  })

  it.each([
    [
      'refused',
      () => json(REJECTED, 422),
      'Confira o projeto em iot.tuya.com ou use outras credenciais.',
    ],
    ['cloud down', () => json({ detail: 'x' }, 502), /Pode ser instabilidade da nuvem/],
  ] as [string, Reply, string | RegExp][])(
    '%s: the alert, still with the saved credentials',
    async (_, reply, message) => {
      replies[SAVED] = reply
      start()
      await savedView()
      await userEvent.click(button('Importar lâmpadas'))
      expect(await screen.findByRole('alert')).toBeTruthy()
      expect(screen.getByText(message)).toBeTruthy()
      expect(await savedView()).toBeTruthy()
      expect(button('Importar lâmpadas').getAttribute('aria-busy')).toBe('false')
    },
  )

  it('forgotten in another tab (404): the form, telling why', async () => {
    replies[SAVED] = () => json({ detail: 'no saved credentials' }, 404)
    start()
    await savedView()
    await userEvent.click(button('Importar lâmpadas'))
    expect(await screen.findByLabelText('Access ID')).toBeTruthy()
    expect(screen.getByText('As credenciais não estão mais salvas')).toBeTruthy()
  })

  it('"Esquecer" erases them and opens an empty form, focused', async () => {
    start()
    await savedView()
    await userEvent.click(button('Esquecer credenciais'))
    const accessId = await screen.findByLabelText<HTMLInputElement>('Access ID')
    expect(calls(FORGET)).toHaveLength(1)
    expect(accessId.value).toBe('')
    expect(document.activeElement).toBe(accessId)
    expect(checkbox().checked).toBe(false)
    // Nothing saved to return to: "Voltar" leaves the step.
    await userEvent.click(button('Voltar'))
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('while forgetting, nothing else can be tapped', async () => {
    replies[FORGET] = (init) => hang(init)
    start()
    await savedView()
    await userEvent.click(button('Esquecer credenciais'))
    for (const name of ['Importar lâmpadas', 'Usar outras credenciais', 'Esquecer credenciais']) {
      expect(button(name).disabled).toBe(true)
    }
  })

  it('a failed "Esquecer" keeps them and says so', async () => {
    replies[FORGET] = () => json({ detail: 'boom' }, 500)
    start()
    await savedView()
    await userEvent.click(button('Esquecer credenciais'))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(await savedView()).toBeTruthy()
    expect(button('Esquecer credenciais').disabled).toBe(false)
  })

  it('"Usar outras credenciais" opens the form, and "Voltar" returns to the saved ones', async () => {
    start()
    await savedView()
    await userEvent.click(button('Usar outras credenciais'))
    await fill()
    await userEvent.click(button('Voltar'))
    expect(await savedView()).toBeTruthy()
    expect(onBack).not.toHaveBeenCalled()
    // What was typed is gone.
    await userEvent.click(button('Usar outras credenciais'))
    expect(screen.getByLabelText<HTMLInputElement>('Access ID').value).toBe('')
    expect(calls(FORGET)).toHaveLength(0)
  })

  it('retrying from the result returns to the saved credentials', async () => {
    replies[SAVED] = () => json(NOTHING_FOUND)
    start()
    await savedView()
    await userEvent.click(button('Importar lâmpadas'))
    await userEvent.click(await screen.findByRole('button', { name: 'Tentar de novo' }))
    expect(await savedView()).toBeTruthy()
  })
})
