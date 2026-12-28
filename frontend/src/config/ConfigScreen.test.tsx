import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConfigIssue, ConfigReport } from '@/api/types'
import { AppToaster } from '@/components/ui/toast'
import { ConfigScreen, type ConfigScreenProps } from './ConfigScreen'
import { useConfigEditor } from './useConfigEditor'

const TEXT = 'rooms:\n  - id: sala\n    name: Sala\n    lamps: []\n'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function ok(unassigned: string[] = ['bf00000000aaa111', 'bf00000000bbb222']): ConfigReport {
  return { valid: true, issues: [], unassigned }
}

function invalid(...issues: ConfigIssue[]): ConfigReport {
  return { valid: false, issues, unassigned: [] }
}

type Handler = (text: string) => Response | Promise<Response>

let serverText: string
let getConfig: () => Response | Promise<Response>
let validate: Handler
let put: Handler
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>

function calls(): { method: string; url: string; text?: string }[] {
  return fetchMock.mock.calls.map(([input, init]) => ({
    method: init?.method ?? 'GET',
    url: String(input),
    ...(init?.body ? { text: (JSON.parse(String(init.body)) as { text: string }).text } : {}),
  }))
}

const methods = () => calls().map((c) => `${c.method} ${c.url}`)

beforeEach(() => {
  serverText = TEXT
  getConfig = () => json({ text: serverText })
  validate = () => json(ok())
  put = (text) => {
    serverText = text
    return json(ok())
  }
  fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const text = init?.body ? (JSON.parse(String(init.body)) as { text: string }).text : ''
    if (url === '/api/config' && method === 'GET') return getConfig()
    if (url === '/api/config/validate' && method === 'POST') return validate(text)
    if (url === '/api/config' && method === 'PUT') return put(text)
    throw new Error(`unexpected request ${method} ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  act(() => {
    toast.dismiss()
  })
  cleanup()
  vi.useRealTimers()
})

interface Options {
  variant?: 'mobile' | 'desktop'
  onBack?: () => void
}

/** The editor state lives in App; here a harness owns it, always open. */
function Harness({ reloads, ...props }: Omit<ConfigScreenProps, 'editor'> & { reloads: number }) {
  const editor = useConfigEditor(reloads, true)
  return <ConfigScreen editor={editor} {...props} />
}

function renderScreen({ variant = 'mobile', onBack = () => {} }: Options = {}) {
  const user = userEvent.setup()
  const tree = (reloads: number) => (
    <>
      <Harness variant={variant} reloads={reloads} onBack={onBack} onImport={() => {}} />
      <AppToaster />
    </>
  )
  const view = render(tree(0))
  let reloads = 0
  const reload = () => {
    reloads += 1
    view.rerender(tree(reloads))
  }
  return { ...view, user, reload }
}

const editor = () => screen.getByRole('textbox', { name: 'Editor de YAML' }) as HTMLTextAreaElement
const syncButton = () => screen.getByRole('button', { name: 'Validar e sincronizar' })

async function loaded() {
  await waitFor(() => expect(editor().value).toBe(TEXT))
  await screen.findByText('Sincronizado')
}

async function toastWith(title: string): Promise<HTMLElement> {
  const text = await screen.findByText(title)
  const card = text.closest('[role="status"]')
  if (!(card instanceof HTMLElement)) throw new Error('no toast card')
  return card
}

describe('loading the config', () => {
  it('loads the text, validates it in the background and lists unassigned lamps', async () => {
    renderScreen()
    await loaded()
    expect(methods()).toEqual(['GET /api/config', 'POST /api/config/validate'])
    expect(calls()[1]!.text).toBe(TEXT)
    const panel = screen.getByRole('region', { name: 'Não atribuídas' })
    expect(within(panel).getByText('2 lâmpadas')).toBeTruthy()
    expect(within(panel).getByText('bf00000000aaa111')).toBeTruthy()
    expect(within(panel).getByText('bf00000000bbb222')).toBeTruthy()
    expect(
      within(panel).getByText(
        'Copie o trecho, cole em lamps: de um cômodo e dê um nome à lâmpada.',
      ),
    ).toBeTruthy()
  })

  it('shows one line number per line and labels the textarea', async () => {
    const { container } = renderScreen()
    await loaded()
    expect(container.querySelectorAll('[data-line-number]')).toHaveLength(5)
    expect(editor().getAttribute('wrap')).toBe('off')
    expect(editor().getAttribute('spellcheck')).toBe('false')
  })

  it('says "Nenhuma" without unassigned lamps', async () => {
    validate = () => json(ok([]))
    renderScreen()
    await loaded()
    const panel = screen.getByRole('region', { name: 'Não atribuídas' })
    expect(within(panel).getByText('Nenhuma')).toBeTruthy()
    expect(within(panel).getByText('Todas as lâmpadas estão em um cômodo.')).toBeTruthy()
    expect(within(panel).queryByRole('button', { name: /Copiar/ })).toBeNull()
    expect(within(panel).getByRole('button', { name: 'Importar da Tuya Cloud' })).toBeTruthy()
  })

  it('shows a skeleton while loading: no status, the button dimmed and disabled', async () => {
    let release: (r: Response) => void = () => {}
    getConfig = () => new Promise<Response>((resolve) => (release = resolve))
    renderScreen()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect((syncButton() as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByText('Sincronizado')).toBeNull()
    expect(screen.getByRole('region', { name: 'Não atribuídas' }).getAttribute('aria-busy')).toBe(
      'true',
    )
    await act(async () => release(json({ text: TEXT })))
    await loaded()
  })

  it('on a network failure shows the error card and retries', async () => {
    getConfig = () => Promise.reject(new TypeError('Failed to fetch'))
    const { user } = renderScreen()
    expect(await screen.findByText('Não foi possível abrir a configuração')).toBeTruthy()
    expect(
      screen.getByText('Sem conexão com o Smarthouse. Confira a rede e tente de novo.'),
    ).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
    getConfig = () => json({ text: serverText })
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    await loaded()
  })

  it('a 5xx says the Smarthouse did not answer', async () => {
    getConfig = () => json({ detail: 'boom' }, 500)
    renderScreen()
    expect(await screen.findByText('Não foi possível abrir a configuração')).toBeTruthy()
    expect(screen.getByText('O Smarthouse não respondeu. Tente de novo.')).toBeTruthy()
    expect(screen.queryByText(/Sem conexão/)).toBeNull()
  })

  it('a timeout (10 s) says the Smarthouse did not answer, like a 5xx', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    getConfig = () => new Promise<Response>(() => {})
    renderScreen()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(await screen.findByText('Não foi possível abrir a configuração')).toBeTruthy()
    expect(screen.getByText('O Smarthouse não respondeu. Tente de novo.')).toBeTruthy()
    expect(screen.queryByText(/Sem conexão/)).toBeNull()
  })

  it('a 422 (file not UTF-8) says the file cannot be read, with the backend message', async () => {
    getConfig = () =>
      json(invalid({ path: [], message: 'file is not valid UTF-8', line: 1, column: 3 }), 422)
    renderScreen()
    expect(await screen.findByText('Não foi possível abrir a configuração')).toBeTruthy()
    expect(
      screen.getByText('Não foi possível ler o arquivo. Corrija o config.yaml e tente de novo.'),
    ).toBeTruthy()
    expect(screen.getByText('file is not valid UTF-8').className).toMatch(/font-mono/)
    expect(screen.queryByText(/Sem conexão/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeTruthy()
  })

  it('normalizes CRLF line ends so positions match the textarea', async () => {
    serverText = 'rooms:\r\n  - id: sala\r\n'
    validate = () => json(invalid({ path: [], message: 'bad', line: 2, column: 9 }))
    const { user } = renderScreen()
    await waitFor(() => expect(editor().value).toBe('rooms:\n  - id: sala\n'))
    await user.click(await screen.findByRole('button', { name: /Linha 2, coluna 9/ }))
    expect(editor().selectionStart).toBe('rooms:\n  - id: sala\n'.indexOf('sala'))
    expect(calls().find((c) => c.method === 'POST')?.text).toBe('rooms:\n  - id: sala\n')
  })
})

describe('editing and syncing', () => {
  it('marks the text as changed', async () => {
    const { user } = renderScreen()
    await loaded()
    await user.type(editor(), '# nota')
    expect(screen.getByText('Alterado')).toBeTruthy()
  })

  it('validates, then PUTs, toasts and goes back to "Sincronizado"', async () => {
    const { user } = renderScreen()
    await loaded()
    await user.type(editor(), '# nota')
    await user.click(syncButton())
    const card = await toastWith('Configuração sincronizada')
    expect(within(card).getByText('A casa já mostra as mudanças.')).toBeTruthy()
    expect(methods().slice(2)).toEqual(['POST /api/config/validate', 'PUT /api/config'])
    expect(calls()[3]!.text).toBe(`${TEXT}# nota`)
    expect(screen.getByText('Sincronizado')).toBeTruthy()
  })

  it('is busy while syncing', async () => {
    let release: (r: Response) => void = () => {}
    const { user } = renderScreen()
    await loaded()
    put = () => new Promise<Response>((resolve) => (release = resolve))
    await user.click(syncButton())
    const busy = await screen.findByRole('button', { name: 'Sincronizando…' })
    expect(busy.getAttribute('aria-busy')).toBe('true')
    expect(screen.getAllByText('Sincronizando…').length).toBeGreaterThanOrEqual(2)
    await act(async () => release(json(ok())))
    expect(await screen.findByText('Sincronizado')).toBeTruthy()
  })

  it('stops before the PUT on issues with a position: box, band, gutter, jump', async () => {
    const issue = {
      path: ['rooms', 0, 'id'],
      message: "duplicate room id 'sala'",
      line: 2,
      column: 9,
    }
    const { user, container } = renderScreen()
    await loaded()
    validate = () => json(invalid(issue))
    await user.type(editor(), ' ')
    await user.click(syncButton())
    expect(await screen.findByText('1 problema. Nada foi sincronizado.')).toBeTruthy()
    expect(methods()).not.toContain('PUT /api/config')
    expect(screen.getByText('YAML inválido')).toBeTruthy()
    expect(screen.getByText("duplicate room id 'sala'")).toBeTruthy()
    expect(screen.getByText('Toque em um problema para ir à linha.')).toBeTruthy()

    const band = container.querySelector<HTMLElement>('[data-problem-line="2"]')
    expect(band?.style.top).toBe('34px') // 14 + (2 - 1) * 20
    const number = container.querySelector('[data-line-number="2"]')
    expect(number?.className).toMatch(/text-danger/)
    expect(container.querySelector('[data-line-number="1"]')?.className).not.toMatch(/text-danger/)

    editor().blur()
    await user.click(screen.getByRole('button', { name: /Linha 2, coluna 9/ }))
    expect(document.activeElement).toBe(editor())
    expect(editor().selectionStart).toBe(TEXT.indexOf('sala'))
    expect(editor().selectionEnd).toBe(TEXT.indexOf('sala'))
  })

  it('places the band with the desktop metrics', async () => {
    const issue = { path: [], message: 'bad', line: 3, column: 1 }
    validate = () => json(invalid(issue))
    const { container } = renderScreen({ variant: 'desktop' })
    await screen.findByText('1 problema. Nada foi sincronizado.')
    const band = container.querySelector<HTMLElement>('[data-problem-line="3"]')
    expect(band?.style.top).toBe('66px') // 18 + (3 - 1) * 24
    expect(screen.getByText('Clique para ir à linha')).toBeTruthy()
  })

  it('labels an issue without position by its path', async () => {
    validate = () =>
      json(
        invalid(
          { path: ['rooms', 1, 'name'], message: 'Field required', line: null, column: null },
          { path: [], message: 'other', line: 1, column: 1 },
        ),
      )
    renderScreen()
    expect(await screen.findByText('2 problemas. Nada foi sincronizado.')).toBeTruthy()
    expect(screen.getByText('Em rooms › 1 › name')).toBeTruthy()
    expect(screen.getByText('Field required')).toBeTruthy()
  })

  it('a clamped jump never throws, even with a non-BMP character', async () => {
    serverText = 'rooms: 💡\n'
    validate = () => json(invalid({ path: [], message: 'bad', line: 9, column: 40 }))
    const { user } = renderScreen()
    await waitFor(() => expect(editor().value).toBe(serverText))
    await user.click(await screen.findByRole('button', { name: /Linha 9, coluna 40/ }))
    expect(editor().selectionStart).toBe(serverText.length)
  })

  it('shows a 422 from the PUT in the same issue box', async () => {
    const { user } = renderScreen()
    await loaded()
    put = () => json(invalid({ path: [], message: "unknown device 'x'", line: 4, column: 5 }), 422)
    await user.type(editor(), ' ')
    await user.click(syncButton())
    expect(await screen.findByText('1 problema. Nada foi sincronizado.')).toBeTruthy()
    expect(screen.getByText("unknown device 'x'")).toBeTruthy()
    expect(screen.getByText('YAML inválido')).toBeTruthy()
  })

  it('a 413 toasts and keeps the edits (nothing is PUT)', async () => {
    const { user } = renderScreen()
    await loaded()
    validate = () =>
      json(
        invalid({
          path: [],
          message: 'request body too large (max 64 KiB)',
          line: null,
          column: null,
        }),
        413,
      )
    await user.type(editor(), '# x')
    await user.click(syncButton())
    const card = await toastWith('Arquivo grande demais')
    expect(within(card).getByText('O limite é de 64 KB. Nada foi sincronizado.')).toBeTruthy()
    expect(methods()).not.toContain('PUT /api/config')
    expect(editor().value).toBe(`${TEXT}# x`)
  })

  it('pre-checks the size and sends nothing over the limit', async () => {
    const { user } = renderScreen()
    await loaded()
    const before = fetchMock.mock.calls.length
    fireEvent.change(editor(), { target: { value: 'a'.repeat(70_000) } })
    await user.click(syncButton())
    expect(await screen.findByText('Arquivo grande demais')).toBeTruthy()
    expect(fetchMock.mock.calls.length).toBe(before)
    expect(editor().value).toHaveLength(70_000)
  })

  it('a network error toasts with retry and keeps the edits', async () => {
    const { user } = renderScreen()
    await loaded()
    validate = () => Promise.reject(new TypeError('Failed to fetch'))
    await user.type(editor(), '# x')
    await user.click(syncButton())
    const card = await toastWith('Sem conexão com o Smarthouse')
    expect(within(card).getByText('Suas edições continuam aqui.')).toBeTruthy()
    expect(editor().value).toBe(`${TEXT}# x`)
    validate = () => json(ok())
    await user.click(within(card).getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Configuração sincronizada')).toBeTruthy()
    expect(calls().at(-1)).toMatchObject({ method: 'PUT', text: `${TEXT}# x` })
  })

  it('a 5xx toasts with retry and keeps the edits', async () => {
    const { user } = renderScreen()
    await loaded()
    put = () => json({ detail: 'boom' }, 500)
    await user.type(editor(), '# x')
    await user.click(syncButton())
    const card = await toastWith('Não foi possível salvar')
    expect(within(card).getByText('Suas edições continuam aqui.')).toBeTruthy()
    expect(editor().value).toBe(`${TEXT}# x`)
    put = () => json(ok())
    await user.click(within(card).getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Configuração sincronizada')).toBeTruthy()
  })
})

describe('sync timeout', () => {
  it('a timeout (10 s) toasts like a 5xx and keeps the edits', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { user } = renderScreen()
    await loaded()
    put = () => new Promise<Response>(() => {})
    await user.type(editor(), '# x')
    await user.click(syncButton())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    const card = await toastWith('Não foi possível salvar')
    expect(within(card).getByText('Suas edições continuam aqui.')).toBeTruthy()
    expect(screen.queryByText('Sem conexão com o Smarthouse')).toBeNull()
    expect(editor().value).toBe(`${TEXT}# x`)
  })
})

describe('no config yet (404)', () => {
  it('starts from the template with a banner, and the PUT creates the file', async () => {
    getConfig = () => json({ detail: 'config not found' }, 404)
    const { user } = renderScreen()
    await waitFor(() =>
      expect(editor().value).toBe('rooms:\n  - id: casa\n    name: Casa\n    lamps: []\n'),
    )
    expect(await screen.findByText('Sem arquivo')).toBeTruthy()
    expect(screen.getByText('Ainda não há configuração')).toBeTruthy()
    expect(
      screen.getByText(
        'Comece por este modelo: troque o [] pelos trechos das lâmpadas abaixo. O arquivo é criado ao sincronizar.',
      ),
    ).toBeTruthy()
    const panel = screen.getByRole('region', { name: 'Não atribuídas' })
    expect(await within(panel).findByText('2 lâmpadas')).toBeTruthy()
    await user.click(syncButton())
    expect(await screen.findByText('Configuração sincronizada')).toBeTruthy()
    expect(calls().at(-1)).toMatchObject({ method: 'PUT', text: editor().value })
    expect(screen.queryByText('Ainda não há configuração')).toBeNull()
    expect(screen.getByText('Sincronizado')).toBeTruthy()
  })
})

describe('config.reloaded', () => {
  it('replaces the text quietly when there are no edits', async () => {
    const { reload } = renderScreen()
    await loaded()
    serverText = `${TEXT}# outside\n`
    reload()
    await waitFor(() => expect(editor().value).toBe(serverText))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(await screen.findByText('Sincronizado')).toBeTruthy()
  })

  it('replaces quietly when the new text equals the edits (our own PUT)', async () => {
    const { user, reload } = renderScreen()
    await loaded()
    await user.type(editor(), '# x')
    serverText = `${TEXT}# x`
    reload()
    await waitFor(() => expect(calls().filter((c) => c.method === 'GET')).toHaveLength(2))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(await screen.findByText('Sincronizado')).toBeTruthy()
  })

  it('with edits shows the conflict; "Usar versão nova" drops them and validates again', async () => {
    const { user, reload } = renderScreen()
    await loaded()
    await user.type(editor(), '# mine')
    serverText = `${TEXT}# theirs\n`
    reload()
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('O arquivo mudou fora deste editor')).toBeTruthy()
    expect(
      within(alert).getByText(
        'Suas edições ainda não foram sincronizadas. Se sincronizar, elas substituem a versão nova.',
      ),
    ).toBeTruthy()
    expect(editor().value).toBe(`${TEXT}# mine`)
    const validations = calls().filter((c) => c.url === '/api/config/validate').length
    await user.click(within(alert).getByRole('button', { name: 'Usar versão nova' }))
    expect(editor().value).toBe(serverText)
    expect(screen.queryByRole('alert')).toBeNull()
    await waitFor(() =>
      expect(calls().filter((c) => c.url === '/api/config/validate').length).toBe(validations + 1),
    )
    expect(calls().at(-1)!.text).toBe(serverText)
    expect(await screen.findByText('Sincronizado')).toBeTruthy()
  })

  it('the reload of our own PUT is no conflict, even with typing during the sync', async () => {
    let release: (r: Response) => void = () => {}
    const { user, reload } = renderScreen()
    await loaded()
    await user.type(editor(), '# sent')
    put = (text) => {
      serverText = text
      return new Promise<Response>((resolve) => (release = resolve))
    }
    await user.click(syncButton())
    await waitFor(() => expect(methods()).toContain('PUT /api/config'))
    await user.type(editor(), '# later')
    reload() // config.reloaded of our PUT arrives before its response
    await waitFor(() => expect(calls().filter((c) => c.method === 'GET')).toHaveLength(2))
    await act(async () => {}) // let the refetch settle
    expect(screen.queryByRole('alert')).toBeNull()
    await act(async () => release(json(ok())))
    expect(await screen.findByText('Configuração sincronizada')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(editor().value).toBe(`${TEXT}# sent# later`)
    expect(screen.getByText('Alterado')).toBeTruthy()
  })

  it('the reload of our own PUT arriving after its response is no conflict either', async () => {
    let release: (r: Response) => void = () => {}
    const { user, reload } = renderScreen()
    await loaded()
    await user.type(editor(), '# sent')
    put = (text) => {
      serverText = text
      return new Promise<Response>((resolve) => (release = resolve))
    }
    await user.click(syncButton())
    await waitFor(() => expect(methods()).toContain('PUT /api/config'))
    await user.type(editor(), '# later')
    await act(async () => release(json(ok())))
    expect(await screen.findByText('Configuração sincronizada')).toBeTruthy()
    reload()
    await waitFor(() => expect(calls().filter((c) => c.method === 'GET')).toHaveLength(2))
    await act(async () => {})
    expect(screen.queryByRole('alert')).toBeNull()
    expect(editor().value).toBe(`${TEXT}# sent# later`)
    expect(screen.getByText('Alterado')).toBeTruthy()
  })

  it('"Manter as minhas" closes the banner and keeps the edits', async () => {
    const { user, reload } = renderScreen()
    await loaded()
    await user.type(editor(), '# mine')
    serverText = `${TEXT}# theirs\n`
    reload()
    const alert = await screen.findByRole('alert')
    await user.click(within(alert).getByRole('button', { name: 'Manter as minhas' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(editor().value).toBe(`${TEXT}# mine`)
    expect(screen.getByText('Alterado')).toBeTruthy()
  })
})

describe('copying a snippet', () => {
  it('copies the snippet and shows "Copiado" for 2 s', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    renderScreen()
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    await loaded()
    const button = screen.getByRole('button', { name: 'Copiar trecho de bf00000000aaa111' })
    await user.click(button)
    expect(await navigator.clipboard.readText()).toBe(
      '      - id: aaa111\n        name: Lâmpada nova\n        device: bf00000000aaa111\n',
    )
    expect(within(button).getByText('Copiado')).toBeTruthy()
    act(() => vi.advanceTimersByTime(2000))
    expect(within(button).getByText('Copiar trecho')).toBeTruthy()
  })

  it('toasts when the clipboard fails', async () => {
    const { user } = renderScreen()
    await loaded()
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'))
    const button = screen.getByRole('button', { name: 'Copiar trecho de bf00000000aaa111' })
    await user.click(button)
    const card = await toastWith('Não foi possível copiar o trecho')
    expect(within(card).getByText('Selecione e copie o texto manualmente.')).toBeTruthy()
    expect(within(button).queryByText('Copiado')).toBeNull()
  })
})

describe('mobile header', () => {
  it('has a Voltar button', async () => {
    const onBack = vi.fn()
    const { user } = renderScreen({ onBack })
    await loaded()
    expect(screen.getByRole('heading', { name: 'Editor de YAML' })).toBeTruthy()
    expect(screen.getByText('config.yaml')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Voltar' }))
    expect(onBack).toHaveBeenCalled()
  })
})
