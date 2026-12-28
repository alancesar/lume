// The manual step (Paper: Onboarding / Cadastro manual, cIE and a2XS): the five
// fields, client validation (cases in manualDevice.test), the actions and the
// sizes. The case tables live in manualDevice.test; here one display per kind.

import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ManualRegistration } from './ManualRegistration'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const STORED = { id: 'bf01', name: 'Teto', ip: '192.168.0.42', version: '3.4', created_at: 'x' }
const saved = (initial_config: string) => json({ ...STORED, initial_config }, 201)
const retried = (initial_config: string) => json({ initial_config })

const fetchMock = vi.fn<typeof fetch>()
let desktop: boolean
let onBack: ReturnType<typeof vi.fn<() => void>>
let onDone: ReturnType<typeof vi.fn<() => void>>

beforeEach(() => {
  desktop = false
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: desktop,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  onBack = vi.fn<() => void>()
  onDone = vi.fn<() => void>()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** Whole-token class check (`text-body` must not match `text-body/50`). */
function hasClass(el: Element, ...tokens: string[]) {
  const list = (el.getAttribute('class') ?? '').split(/\s+/)
  for (const token of tokens) expect(list, `${token} in "${list.join(' ')}"`).toContain(token)
}

const renderForm = () => render(<ManualRegistration onBack={onBack} onDone={onDone} />)
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const submit = () => screen.getByRole('button', { name: 'Adicionar lâmpada' })
const cancel = () => screen.getByRole('button', { name: 'Cancelar' })

const NAME = 'Nome'
const ID = 'Device ID'
const KEY = 'Local key'
const IP = 'IP (opcional)'
const VERSION = 'Versão do protocolo (opcional)'

describe('manual form', () => {
  it('header, the five fields in order with their hints, and the two actions', () => {
    renderForm()
    const header = screen.getByRole('banner')
    expect(within(header).getByRole('heading', { level: 1, name: 'Cadastro manual' })).toBeTruthy()
    expect(within(header).getByText('Uma lâmpada por vez')).toBeTruthy()
    const labels = [...document.querySelectorAll('label')].map((l) => l.textContent)
    expect(labels).toEqual([NAME, ID, KEY, IP, VERSION])
    expect(field(NAME).getAttribute('aria-describedby')).toBeNull()
    for (const [label, hint] of [
      [ID, 'Está no app Tuya, nas informações do dispositivo.'],
      [KEY, 'Fica criptografada e não aparece de novo.'],
      [IP, 'Sem IP, a lâmpada é descoberta pela rede a cada 60 s.'],
      [VERSION, 'Sem escolher, vale a descoberta na rede (ou 3.3).'],
    ]) {
      const id = field(label!).getAttribute('aria-describedby')!
      expect(document.getElementById(id)?.textContent).toBe(hint)
    }
    expect(submit().getAttribute('type')).toBe('submit')
    expect(cancel().getAttribute('type')).toBe('button')
    expect(
      screen.getAllByRole('button').map((b) => b.textContent || b.getAttribute('aria-label')),
    ).toEqual(['Voltar', 'Adicionar lâmpada', 'Cancelar'])
  })

  it('input attributes: no autofill, mono for id/key/ip, a masked key, no IP keypad', () => {
    renderForm()
    const attrs = (label: string, ...names: string[]) =>
      names.map((name) => field(label).getAttribute(name))
    expect(attrs(NAME, 'type', 'autocomplete', 'placeholder')).toEqual([
      'text',
      'off',
      'Luminária do teto',
    ])
    expect(
      attrs(ID, 'type', 'autocomplete', 'spellcheck', 'autocapitalize', 'autocorrect'),
    ).toEqual(['text', 'off', 'false', 'none', 'off'])
    // Not type="password": browsers offer to save those, whatever autocomplete says (#82).
    expect(
      attrs(KEY, 'type', 'autocomplete', 'spellcheck', 'autocapitalize', 'autocorrect'),
    ).toEqual(['text', 'off', 'false', 'none', 'off'])
    hasClass(field(KEY), '[-webkit-text-security:disc]')
    for (const label of [NAME, ID, IP]) expect(field(label).className).not.toMatch(/text-security/)
    expect(attrs(IP, 'type', 'autocomplete', 'spellcheck', 'placeholder', 'inputmode')).toEqual([
      'text',
      'off',
      'false',
      '192.168.0.42',
      null,
    ])
    for (const label of [ID, KEY]) expect(field(label).getAttribute('placeholder')).toBeNull()
    for (const label of [ID, KEY, IP]) hasClass(field(label), 'font-mono', 'text-[14px]')
    hasClass(field(NAME), 'text-body')
    expect(field(NAME).className).not.toMatch(/font-mono/)
  })

  it('the version select: "Detectar automaticamente" then 3.1–3.5, muted until chosen', async () => {
    renderForm()
    const select = field(VERSION) as unknown as HTMLSelectElement
    expect(select.tagName).toBe('SELECT')
    const options = [...select.options].map((o) => [o.value, o.textContent])
    expect(options).toEqual([
      ['', 'Detectar automaticamente'],
      ...['3.1', '3.2', '3.3', '3.4', '3.5'].map((v) => [v, v]),
    ])
    hasClass(select, 'text-body', 'text-muted/70', 'pr-[46px]', 'appearance-none')
    await userEvent.selectOptions(select, '3.4')
    hasClass(select, 'text-foreground')
    expect(select.className).not.toMatch(/text-muted\/70/)
  })

  it('"Voltar" and "Cancelar" go back', async () => {
    renderForm()
    await userEvent.click(screen.getByRole('button', { name: 'Voltar' }))
    await userEvent.click(cancel())
    expect(onBack).toHaveBeenCalledTimes(2)
  })
})

describe('client validation', () => {
  it('empty fields: the error replaces the hint, danger label and border, nothing sent', async () => {
    renderForm()
    await userEvent.type(field(IP), '192.168.0.300')
    await userEvent.click(submit())
    for (const [label, message] of [
      [NAME, 'Preencha este campo.'],
      [ID, 'Preencha este campo.'],
      [KEY, 'Preencha este campo.'],
      [IP, 'IP inválido. Use o formato 192.168.0.42.'],
    ]) {
      const input = field(label!)
      expect(input.getAttribute('aria-invalid')).toBe('true')
      expect(document.getElementById(input.getAttribute('aria-describedby')!)?.textContent).toBe(
        message,
      )
      hasClass(input, 'border-danger')
      hasClass(screen.getByText(label!, { selector: 'label' }), 'text-caption', 'text-danger')
    }
    expect(screen.queryByText('Está no app Tuya, nas informações do dispositivo.')).toBeNull()
    expect(field(VERSION).getAttribute('aria-invalid')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('a name over 100 characters', async () => {
    renderForm()
    await userEvent.click(field(NAME))
    await userEvent.paste('a'.repeat(101))
    await userEvent.click(submit())
    expect(screen.getByText('Use até 100 caracteres.')).toBeTruthy()
  })
})

describe('layout and sizes (Paper)', () => {
  it('form 32 on top and gap 20; actions 28 on top and gap 12; 24 at the sides on mobile', () => {
    renderForm()
    const form = field(NAME).closest('form')!
    hasClass(form.children[0]!, 'flex', 'flex-col', 'gap-5', 'px-6', 'pt-8', 'lg:px-0')
    hasClass(submit().parentElement!, 'flex', 'flex-col', 'gap-3', 'pt-7', 'px-6', 'lg:px-0')
  })

  it('desktop: a row, "Cancelar" on the left (row-reverse, primary first), halves', () => {
    desktop = true
    renderForm()
    const actions = submit().parentElement!
    hasClass(actions, 'lg:flex-row-reverse')
    expect([...actions.children]).toEqual([submit(), cancel()])
    hasClass(submit(), 'lg:flex-1', 'bg-accent')
    hasClass(cancel(), 'lg:flex-1', 'bg-surface', 'text-body', 'text-foreground')
  })

  it('labels and hints are 13px captions; hints muted at 18px', () => {
    renderForm()
    hasClass(screen.getByText(NAME, { selector: 'label' }), 'text-caption', 'text-muted')
    hasClass(screen.getByText('Fica criptografada e não aparece de novo.'), 'text-caption')
    hasClass(screen.getByText('Fica criptografada e não aparece de novo.'), 'leading-[18px]')
  })
})

async function fill() {
  await userEvent.type(field(NAME), '  Teto ')
  await userEvent.type(field(ID), ' bf01')
  await userEvent.type(field(KEY), ' k3y ')
  await userEvent.type(field(IP), '192.168.0.42 ')
  await userEvent.selectOptions(field(VERSION), '3.4')
}

const FILLED = ['  Teto ', ' bf01', ' k3y ', '192.168.0.42 ', '3.4']
const shown = () => [NAME, ID, KEY, IP, VERSION].map((label) => field(label).value)

describe('save', () => {
  it('201: POSTs exactly the five keys once, clears the form, then hands back', async () => {
    fetchMock.mockImplementation(async () => {
      expect(onDone).not.toHaveBeenCalled()
      return saved('created')
    })
    renderForm()
    await fill()
    await userEvent.click(submit())
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [input, init] = fetchMock.mock.calls[0]!
    expect([String(input), init?.method]).toEqual(['/api/devices', 'POST'])
    expect(JSON.parse(String(init?.body))).toStrictEqual({
      id: 'bf01',
      name: 'Teto',
      local_key: ' k3y ',
      ip: '192.168.0.42',
      version: '3.4',
    })
    expect(shown()).toEqual(['', '', '', '', ''])
  })

  it('while saving: fields, "Cancelar" and "Voltar" disabled; busy primary; one request', async () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}))
    renderForm()
    await fill()
    await userEvent.click(submit())
    const busy = screen.getByRole('button', { name: 'Adicionando lâmpada…' })
    expect(busy.getAttribute('aria-busy')).toBe('true')
    hasClass(busy, 'opacity-85')
    hasClass(busy.querySelector('svg')!, 'animate-spin')
    for (const label of [NAME, ID, KEY, IP, VERSION]) {
      expect(field(label).disabled).toBe(true)
      hasClass(field(label).closest('.flex.flex-col.gap-2')!, 'opacity-50')
    }
    expect((cancel() as HTMLButtonElement).disabled).toBe(true)
    hasClass(cancel(), 'disabled:opacity-40')
    expect(screen.getByRole('button', { name: 'Voltar' }).hasAttribute('disabled')).toBe(true)
    await userEvent.click(busy)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('409: "Já existe uma lâmpada com este ID." on Device ID, every value kept', async () => {
    fetchMock.mockResolvedValue(json({ detail: 'device already exists' }, 409))
    renderForm()
    await fill()
    await userEvent.click(submit())
    expect(await screen.findByText('Já existe uma lâmpada com este ID.')).toBeTruthy()
    expect(field(ID).getAttribute('aria-invalid')).toBe('true')
    expect(shown()).toEqual(FILLED)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(onDone).not.toHaveBeenCalled()
    expect(submit().getAttribute('aria-busy')).not.toBe('true')
  })

  it('422 on a field marks it without the backend text', async () => {
    const issue = { path: ['name'], message: 'backend text', line: null, column: null }
    fetchMock.mockResolvedValue(json({ valid: false, issues: [issue], unassigned: [] }, 422))
    renderForm()
    await fill()
    await userEvent.click(submit())
    expect(await screen.findByText('Preencha este campo.')).toBeTruthy()
    expect(field(NAME).getAttribute('aria-invalid')).toBe('true')
    expect(screen.queryByText('backend text')).toBeNull()
  })

  it('network: one alert, the last item of the form; values kept; a new attempt clears it', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    fetchMock.mockImplementationOnce(() => new Promise<Response>(() => {}))
    renderForm()
    await fill()
    await userEvent.click(submit())
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(
      'Não foi possível falar com o SmarthouseConfira a rede e tente de novo.',
    )
    expect(alert.parentElement?.lastElementChild).toBe(alert)
    expect(alert.parentElement).toBe(field(NAME).closest('form')!.children[0])
    expect(shown()).toEqual(FILLED)
    await userEvent.click(submit())
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

// Paper: Onboarding / 4 Manual / Falha na config and Config mantida.
describe('the lamp is stored but in no room', () => {
  const headline = () => screen.findByRole('heading', { level: 2, name: 'Lâmpada salva' })
  const retry = () => screen.getByRole('button', { name: 'Tentar de novo' })
  const urls = () => fetchMock.mock.calls.map(([input]) => String(input))

  async function save(...replies: (Response | Error)[]) {
    for (const reply of replies) {
      if (reply instanceof Error) fetchMock.mockRejectedValueOnce(reply)
      else fetchMock.mockResolvedValueOnce(reply)
    }
    renderForm()
    await fill()
    await userEvent.click(submit())
    await headline()
  }

  function expectLamp() {
    const header = screen.getByRole('banner')
    expect(within(header).getByRole('heading', { level: 1, name: 'Cadastro manual' })).toBeTruthy()
    expect(within(header).getByText('Resultado')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Voltar' })).toBeNull()
    const row = within(screen.getByRole('list', { name: 'Lâmpada salva' })).getByRole('listitem')
    expect([...row.querySelectorAll('p')].map((p) => p.textContent)).toEqual(['Teto', 'bf01'])
    expect(row.querySelector('svg')!.getAttribute('class')).toMatch(/lucide-check(\s|$)/)
  }

  const expectAlert = (title: string, message: string) =>
    expect(screen.getByRole('alert').textContent).toBe(title + message)

  it('failed: what happened, and "Tentar de novo" does not send the lamp again', async () => {
    await save(saved('failed'), retried('created'))
    expectLamp()
    expect(screen.getByText('Mas o cômodo “Casa” não foi criado.')).toBeTruthy()
    expectAlert(
      'Não foi possível criar a configuração',
      'Tente de novo: a lâmpada continua salva e o cômodo “Casa” é criado com ela.',
    )
    expect(screen.getByRole('alert').className).toMatch(/--color-danger\)_14%/)
    expect(screen.getAllByRole('button')).toEqual([retry()])
    expect(onDone).not.toHaveBeenCalled()
    await userEvent.click(retry())
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    expect(urls()).toEqual(['/api/devices', '/api/onboarding/config'])
    expect(fetchMock.mock.calls[1]![1]?.body).toBeUndefined()
  })

  it('exists: the notice to place it in a room, then "Ir para a casa"', async () => {
    await save(saved('exists'))
    expectLamp()
    expectAlert(
      'Sua configuração foi mantida',
      'Já havia um config.yaml. Coloque a nova lâmpada em um cômodo no editor de YAML.',
    )
    expect(screen.getByRole('alert').className).toMatch(/--color-accent\)_14%/)
    expect(screen.queryByText(/não foi criado/)).toBeNull()
    expect(onDone).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Ir para a casa' }))
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('a retry that fails again keeps the screen and can be repeated', async () => {
    await save(saved('failed'), retried('failed'), retried('created'))
    await userEvent.click(retry())
    await vi.waitFor(() => expect(retry().getAttribute('aria-busy')).toBe('false'))
    expect(screen.getByText('Não foi possível criar a configuração')).toBeTruthy()
    expect(onDone).not.toHaveBeenCalled()
    await userEvent.click(retry())
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
  })

  it('a retry that finds a config.yaml shows that it was kept', async () => {
    await save(saved('failed'), retried('exists'))
    await userEvent.click(retry())
    expect(await screen.findByText('Sua configuração foi mantida')).toBeTruthy()
    expect(onDone).not.toHaveBeenCalled()
  })

  it('a retry without network says so, and the next failure is about the config again', async () => {
    await save(saved('failed'), new TypeError('Failed to fetch'), retried('failed'))
    await userEvent.click(retry())
    await screen.findByText('Não foi possível falar com o Smarthouse')
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    await userEvent.click(retry())
    expect(await screen.findByText('Não foi possível criar a configuração')).toBeTruthy()
  })

  it('a lost answer may have created "Casa": "exists" on the next retry is not "kept"', async () => {
    await save(saved('failed'), new TypeError('Failed to fetch'), retried('exists'))
    await userEvent.click(retry())
    await screen.findByText('Não foi possível falar com o Smarthouse')
    await userEvent.click(retry())
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    expect(screen.queryByText('Sua configuração foi mantida')).toBeNull()
  })

  it('the lamp was removed meanwhile (skipped): back to the empty form', async () => {
    await save(saved('failed'), retried('skipped'))
    await userEvent.click(retry())
    expect(await screen.findByRole('button', { name: 'Adicionar lâmpada' })).toBeTruthy()
    expect(shown()).toEqual(['', '', '', '', ''])
    expect(onDone).not.toHaveBeenCalled()
  })

  it('leaving mid-retry: a late "created" still makes the gate check again', async () => {
    await save(saved('failed'))
    let resolve!: (response: Response) => void
    fetchMock.mockImplementation(() => new Promise<Response>((r) => (resolve = r)))
    await userEvent.click(retry())
    cleanup()
    resolve(retried('created'))
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
  })

  it('while retrying: busy, and a second click sends nothing', async () => {
    await save(saved('failed'))
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}))
    await userEvent.click(retry())
    expect(retry().getAttribute('aria-busy')).toBe('true')
    hasClass(retry(), 'opacity-85')
    hasClass(retry().querySelector('svg')!, 'animate-spin')
    await userEvent.click(retry())
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
