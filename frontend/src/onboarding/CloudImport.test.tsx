// The Tuya Cloud step (Paper: Onboarding / 2 Tuya Cloud): the credentials form,
// its client validation (backend limits: 1–128 chars, not blank) and the header.

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CloudImport } from './CloudImport'
import type { CloudImportResult, ConfigReport } from '../api/types'
import { hang } from '../test/hang'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function report(...paths: (string | number)[][]): ConfigReport {
  return {
    valid: false,
    issues: paths.map((path) => ({ path, message: 'backend text', line: null, column: null })),
    unassigned: [],
  }
}

const NONE: CloudImportResult = {
  imported: [],
  updated: [],
  skipped: [],
  initial_config: 'skipped',
}
const ID = 'my-access-id'
const SECRET = 'my-very-secret'

const fetchMock = vi.fn<typeof fetch>()
let onBack: ReturnType<typeof vi.fn<() => void>>
let onDone: ReturnType<typeof vi.fn<() => void>>
let onManual: ReturnType<typeof vi.fn<() => void>>

beforeEach(() => {
  fetchMock.mockReset()
  // Nothing remembered; savedCredentials.test.tsx covers the rest. Answered outside
  // fetchMock, so the calls counted here are the ones the form makes.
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
  onBack = vi.fn<() => void>()
  onDone = vi.fn<() => void>()
  onManual = vi.fn<() => void>()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function renderForm() {
  render(<CloudImport onBack={onBack} onDone={onDone} onManual={onManual} />)
  await screen.findByLabelText('Access ID')
}

const accessId = () => screen.getByLabelText('Access ID')
const secret = () => screen.getByLabelText('Access Secret')
const region = () => screen.getByLabelText('Região')
const submit = () => screen.getByRole('button', { name: 'Importar lâmpadas' })

async function fill() {
  await userEvent.type(accessId(), ID)
  await userEvent.type(secret(), SECRET)
  await userEvent.selectOptions(region(), 'eu')
}

function importCalls() {
  return fetchMock.mock.calls.filter(([input]) => String(input) === '/api/onboarding/import')
}

describe('credentials form', () => {
  it('shows the header, the three fields, the button and the note', async () => {
    await renderForm()
    const header = screen.getByRole('banner')
    expect(within(header).getByRole('heading', { level: 1, name: 'Importar da Tuya Cloud' }))
    expect(within(header).getByText('Passo 1 de 2 · credenciais')).toBeTruthy()
    expect(header.className).toMatch(/\bpt-3\b/)
    expect(header.className).toMatch(/\bpx-6\b/)

    expect(accessId().getAttribute('type')).toBe('text')
    expect(accessId().className).toMatch(/font-mono/)
    // Not type="password": browsers offer to save those, whatever autocomplete says (#82).
    expect(secret().getAttribute('type')).toBe('text')
    expect(secret().className).toContain('[-webkit-text-security:disc]')
    expect(accessId().className).not.toMatch(/text-security/)
    // A text input turns these on by default; a password one does not.
    expect(
      ['spellcheck', 'autocapitalize', 'autocorrect'].map((name) => secret().getAttribute(name)),
    ).toEqual(['false', 'none', 'off'])
    expect(secret().className).toMatch(/font-mono/)
    expect(screen.getByText('Encontre os dois no seu projeto em iot.tuya.com.')).toBeTruthy()
    expect(region().tagName).toBe('SELECT')
    expect(submit().getAttribute('type')).toBe('submit')
    expect(
      screen.getByText(
        'O ID e o Secret não são salvos. Guardamos só as chaves locais das lâmpadas, criptografadas neste servidor.',
      ),
    ).toBeTruthy()
  })

  it('lists the Tuya regions in order, none chosen yet', async () => {
    await renderForm()
    const options = within(region()).getAllByRole('option') as HTMLOptionElement[]
    expect(options.map((o) => [o.value, o.textContent])).toEqual([
      ['', 'Escolha a região'],
      ['cn', 'China'],
      ['us', 'Américas (Oeste)'],
      ['us-e', 'Américas (Leste)'],
      ['eu', 'Europa (Central)'],
      ['eu-w', 'Europa (Oeste)'],
      ['in', 'Índia'],
      ['sg', 'Singapura'],
    ])
    expect((region() as HTMLSelectElement).value).toBe('')
  })

  it('the region placeholder is muted at 70% until one is chosen; the chevron has 46px', async () => {
    await renderForm()
    expect(region().className).toMatch(/(^|\s)text-muted\/70(\s|$)/)
    expect(region().className).not.toMatch(/(^|\s)text-foreground(\s|$)/)
    expect(region().className).toMatch(/(^|\s)pr-\[46px\](\s|$)/)
    await userEvent.selectOptions(region(), 'eu')
    expect(region().className).not.toMatch(/(^|\s)text-muted\/70(\s|$)/)
    expect(region().className).toMatch(/(^|\s)text-foreground(\s|$)/)
  })

  it('"Voltar" goes back', async () => {
    await renderForm()
    await userEvent.click(screen.getByRole('button', { name: 'Voltar' }))
    expect(onBack).toHaveBeenCalledTimes(1)
  })
})

describe('validation', () => {
  it('every empty field says "Preencha este campo." and nothing is sent', async () => {
    await renderForm()
    await userEvent.click(submit())
    for (const field of [accessId(), secret(), region()]) {
      expect(field.getAttribute('aria-invalid')).toBe('true')
      const message = document.getElementById(field.getAttribute('aria-describedby')!)
      expect(message?.textContent).toBe('Preencha este campo.')
      expect(message?.className).toMatch(/text-danger/)
    }
    expect(screen.queryByText('Encontre os dois no seu projeto em iot.tuya.com.')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('blank (only spaces) counts as empty', async () => {
    await renderForm()
    await userEvent.type(accessId(), '   ')
    await userEvent.click(submit())
    expect(accessId().getAttribute('aria-invalid')).toBe('true')
    expect(screen.getAllByText('Preencha este campo.')).toHaveLength(3)
  })

  it('an Access ID or Secret over 128 characters says "Use até 128 caracteres."', async () => {
    await renderForm()
    await userEvent.click(accessId())
    await userEvent.paste('a'.repeat(129))
    await userEvent.click(secret())
    await userEvent.paste('b'.repeat(129))
    await userEvent.selectOptions(region(), 'eu')
    await userEvent.click(submit())
    expect(screen.getAllByText('Use até 128 caracteres.')).toHaveLength(2)
    expect(region().getAttribute('aria-invalid')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('labels keep the 13px caption size, with and without an error', async () => {
    await renderForm()
    const label = () => screen.getByText('Access ID', { selector: 'label' })
    expect(label().className).toMatch(/(^|\s)text-caption(\s|$)/)
    expect(label().className).toMatch(/(^|\s)text-muted(\s|$)/)
    await userEvent.click(submit())
    expect(label().className).toMatch(/(^|\s)text-caption(\s|$)/)
    expect(label().className).toMatch(/(^|\s)text-danger(\s|$)/)
  })

  it('the label of a field in error turns danger', async () => {
    await renderForm()
    await userEvent.click(submit())
    expect(screen.getByText('Access ID', { selector: 'label' }).className).toMatch(/text-danger/)
  })

  it('128 characters are fine', async () => {
    await renderForm()
    await userEvent.click(accessId())
    await userEvent.paste('a'.repeat(128))
    await userEvent.click(submit())
    expect(accessId().getAttribute('aria-invalid')).toBeNull()
  })
})

describe('import', () => {
  it('sends exactly {access_id, secret, region} once', async () => {
    fetchMock.mockImplementation(async () => json(NONE))
    await renderForm()
    await fill()
    await userEvent.click(submit())
    expect(importCalls()).toHaveLength(1)
    const [, init] = importCalls()[0]!
    expect(init?.method).toBe('POST')
    expect(init?.body).toBe(JSON.stringify({ access_id: ID, secret: SECRET, region: 'eu' }))
  })

  it('while importing: fields and "Voltar" disabled, busy button, the wait note', async () => {
    fetchMock.mockImplementation((_input, init) => hang(init))
    await renderForm()
    await fill()
    await userEvent.click(submit())
    for (const field of [accessId(), secret(), region()]) {
      expect((field as HTMLInputElement).disabled).toBe(true)
    }
    const back = screen.getByRole('button', { name: 'Voltar' }) as HTMLButtonElement
    expect(back.disabled).toBe(true)
    expect(back.className).toMatch(/disabled:opacity-40/)
    const busy = screen.getByRole('button', { name: 'Importando lâmpadas…' })
    expect(busy.getAttribute('aria-busy')).toBe('true')
    expect(busy.querySelector('svg.animate-spin')).toBeTruthy()
    expect(
      screen.getByText('Buscando suas lâmpadas na Tuya Cloud. Pode levar até 20 segundos.'),
    ).toBeTruthy()
    expect(screen.queryByText(/O ID e o Secret não são salvos/)).toBeNull()

    await userEvent.click(busy)
    expect(importCalls()).toHaveLength(1)
    await userEvent.click(back)
    expect(onBack).not.toHaveBeenCalled()
  })

  it('waits for the 30 s import timeout, not the 10 s one', async () => {
    fetchMock.mockImplementation((_input, init) => hang(init))
    await renderForm()
    await fill()
    vi.useFakeTimers()
    try {
      fireEvent.click(submit())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(29_999)
      })
      expect(screen.getByRole('button', { name: 'Importando lâmpadas…' })).toBeTruthy()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(screen.getByRole('alert').textContent).toContain(
        'Não foi possível falar com o Smarthouse',
      )
    } finally {
      vi.useRealTimers()
    }
  })
})

type Reply = () => Response | Promise<Response>

describe('import errors', () => {
  const DANGER = /--color-danger\)_14%/
  const NOTICE = /--color-accent\)_14%/

  it.each([
    [
      '422 with a root issue',
      () => json(report([]), 422),
      'A Tuya Cloud recusou as credenciais',
      'Confira o Access ID, o Secret e a região do seu projeto em iot.tuya.com.',
      DANGER,
    ],
    [
      '422 with an unknown path',
      () => json(report(['body']), 422),
      'A Tuya Cloud recusou as credenciais',
      'Confira o Access ID, o Secret e a região do seu projeto em iot.tuya.com.',
      DANGER,
    ],
    [
      '502',
      () => json({ detail: 'tuya cloud request failed' }, 502),
      'A Tuya Cloud não respondeu',
      'Pode ser instabilidade da nuvem ou da sua internet. Tente de novo em instantes.',
      DANGER,
    ],
    [
      '503 import in progress',
      () => json({ detail: 'cloud import in progress' }, 503),
      'Uma importação ainda está em andamento',
      'Espere alguns segundos e tente de novo.',
      NOTICE,
    ],
    [
      '503 device store unavailable',
      () => json({ detail: 'device store unavailable' }, 503),
      'O Smarthouse não conseguiu acessar os dados salvos',
      'Sua rede está bem. O motivo está no log do servidor.',
      DANGER,
    ],
    [
      '503 unavailable',
      () => json({ detail: 'cloud import unavailable' }, 503),
      'Não foi possível falar com o Smarthouse',
      'Confira a rede e tente de novo.',
      DANGER,
    ],
    [
      '500',
      () => json({ detail: 'boom' }, 500),
      'Não foi possível falar com o Smarthouse',
      'Confira a rede e tente de novo.',
      DANGER,
    ],
    [
      'network',
      () => Promise.reject(new TypeError('Failed to fetch')),
      'Não foi possível falar com o Smarthouse',
      'Confira a rede e tente de novo.',
      DANGER,
    ],
  ] as [string, Reply, string, string, RegExp][])(
    '%s: the alert, with what was typed kept',
    async (_, reply, title, message, tone) => {
      fetchMock.mockImplementation(async () => reply())
      await renderForm()
      await fill()
      await userEvent.click(submit())
      const alert = await screen.findByRole('alert')
      expect(within(alert).getByText(title)).toBeTruthy()
      expect(within(alert).getByText(message)).toBeTruthy()
      expect(alert.className).toMatch(tone)
      expect(document.body.textContent).not.toMatch(/backend text|tuya cloud|boom|unavailable/)
      expect((accessId() as HTMLInputElement).value).toBe(ID)
      expect((secret() as HTMLInputElement).value).toBe(SECRET)
      expect((region() as HTMLSelectElement).value).toBe('eu')
      expect((accessId() as HTMLInputElement).disabled).toBe(false)
      expect(submit().getAttribute('aria-busy')).not.toBe('true')
    },
  )

  it('the alert sits above the button', async () => {
    fetchMock.mockImplementation(async () => json({ detail: 'x' }, 502))
    await renderForm()
    await fill()
    await userEvent.click(submit())
    const alert = await screen.findByRole('alert')
    expect(alert.compareDocumentPosition(submit()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('422 on fields marks those fields, without the alert nor the backend text', async () => {
    fetchMock.mockImplementation(async () => json(report(['access_id'], ['secret']), 422))
    await renderForm()
    await fill()
    await userEvent.click(submit())
    await screen.findAllByText('Preencha este campo.')
    expect(accessId().getAttribute('aria-invalid')).toBe('true')
    expect(secret().getAttribute('aria-invalid')).toBe('true')
    expect(region().getAttribute('aria-invalid')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText('backend text')).toBeNull()
  })

  it('a new attempt clears the previous alert', async () => {
    fetchMock
      .mockImplementationOnce(async () => json({ detail: 'x' }, 502))
      .mockImplementation((_input, init) => hang(init))
    await renderForm()
    await fill()
    await userEvent.click(submit())
    await screen.findByRole('alert')
    await userEvent.click(submit())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(importCalls()).toHaveLength(2)
  })
})

describe('result screen', () => {
  const device = (id: string) => ({
    id,
    name: `Lâmpada ${id}`,
    ip: null,
    version: null,
    created_at: '2026-12-20T10:00:00Z',
    // Never part of the API; a sentinel to prove nothing like it is rendered.
    local_key: 'LOCAL-KEY-SENTINEL',
  })

  it.each([
    [2, '2 lâmpadas importadas'],
    [1, '1 lâmpada importada'],
  ])(
    '%i imported: the title, no "Voltar", and "Ir para a casa" ends the flow',
    async (n, title) => {
      const imported = Array.from({ length: n }, (_, i) => device(`dev-${i}`))
      fetchMock.mockImplementation(async () =>
        json({ ...NONE, imported, initial_config: 'created' }),
      )
      await renderForm()
      await fill()
      await userEvent.click(submit())
      const header = await screen.findByRole('banner')
      expect(within(header).getByRole('heading', { level: 1, name: 'Lâmpadas encontradas' }))
      expect(within(header).getByText('Passo 2 de 2 · resultado')).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Voltar' })).toBeNull()
      expect(screen.getByRole('heading', { level: 2, name: title }).className).toMatch(
        /text-headline/,
      )
      expect(document.body.innerHTML).not.toContain('LOCAL-KEY-SENTINEL')
      expect(screen.queryByLabelText('Access Secret')).toBeNull()

      await userEvent.click(screen.getByRole('button', { name: 'Ir para a casa' }))
      expect(onDone).toHaveBeenCalledTimes(1)
    },
  )

  it.each([
    ['failed (a2Q4)', { imported: [device('d1')], initial_config: 'failed' }, 'Tentar de novo'],
    [
      'nothing usable (a2NQ)',
      { skipped: [{ id: 't', name: 'Tomada', reason: 'not_a_light' }] },
      'Tentar outra conta',
    ],
    ['nothing found (b3AM)', {}, 'Tentar de novo'],
  ] as [string, Partial<CloudImportResult>, string][])(
    '%s: its retry brings the form back with what was typed, ready to send again',
    async (_, reply, action) => {
      fetchMock.mockImplementation(async () => json({ ...NONE, ...reply }))
      await renderForm()
      await fill()
      await userEvent.click(submit())
      await userEvent.click(await screen.findByRole('button', { name: action }))
      expect((accessId() as HTMLInputElement).value).toBe(ID)
      expect((secret() as HTMLInputElement).value).toBe(SECRET)
      expect((region() as HTMLSelectElement).value).toBe('eu')
      expect(screen.queryByRole('alert')).toBeNull()
      expect(submit().getAttribute('aria-busy')).not.toBe('true')
      await userEvent.click(submit())
      expect(importCalls()).toHaveLength(2)
      expect(importCalls()[1]![1]?.body).toBe(
        JSON.stringify({ access_id: ID, secret: SECRET, region: 'eu' }),
      )
      expect(onDone).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['nothing usable (a2NQ)', [{ id: 't', name: 'Tomada', reason: 'not_a_light' }]],
    ['nothing found (b3AM)', []],
  ] as [string, CloudImportResult['skipped']][])(
    '%s: "Cadastrar manualmente" asks for the manual step',
    async (_, skipped) => {
      fetchMock.mockImplementation(async () => json({ ...NONE, skipped }))
      await renderForm()
      await fill()
      await userEvent.click(submit())
      await userEvent.click(await screen.findByRole('button', { name: 'Cadastrar manualmente' }))
      expect(onManual).toHaveBeenCalledTimes(1)
      expect(onDone).not.toHaveBeenCalled()
    },
  )
})
