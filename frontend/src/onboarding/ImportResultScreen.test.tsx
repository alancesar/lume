// The import result screen (Paper: Lâmpadas encontradas cG7/a2KW, Reimportação
// b3BW, Configuração mantida b3EB, Falha a2Q4, Nenhuma importada a2NQ, Nenhuma
// encontrada b3AM): the summary, the three device groups and the actions.

import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CloudImportResult, SkipReason, SkippedDevice, StoredDevice } from '../api/types'
import { SECONDARY_BUTTON } from '../lib/buttons'
import { ImportResultScreen } from './ImportResultScreen'

const device = (id: string, name = `Lâmpada ${id}`) => ({
  id,
  name,
  ip: null,
  version: null,
  created_at: '2026-12-20T10:00:00Z',
  // Never part of the API; a sentinel to prove nothing like it is rendered.
  local_key: 'LOCAL-KEY-SENTINEL',
})
const skip = (id: string, name: string, reason: SkipReason): SkippedDevice => ({ id, name, reason })

function result(
  initial_config: CloudImportResult['initial_config'],
  imported: StoredDevice[],
  skipped: SkippedDevice[] = [],
): CloudImportResult {
  return { imported, updated: [], skipped, initial_config }
}

let onDone: ReturnType<typeof vi.fn<() => void>>
let onRetry: ReturnType<typeof vi.fn<() => void>>
let onManual: ReturnType<typeof vi.fn<() => void>>

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  onDone = vi.fn<() => void>()
  onRetry = vi.fn<() => void>()
  onManual = vi.fn<() => void>()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function show(value: CloudImportResult) {
  render(
    <ImportResultScreen result={value} onDone={onDone} onRetry={onRetry} onManual={onManual} />,
  )
}

/** Whole-token class check (`text-body` must not match `text-body/50`). */
function hasClass(el: Element, ...tokens: string[]) {
  const list = el.className.toString().split(/\s+/)
  for (const token of tokens) expect(list, `${token} in "${el.className}"`).toContain(token)
}

const headline = () => screen.getByRole('heading', { level: 2 })
const buttons = () => screen.getAllByRole('button').map((b) => b.textContent)
const group = (name: string | RegExp) => screen.getByRole('region', { name })

const TWO = [device('bf01', 'Luminária do teto'), device('bf02', 'Abajur')]
const MIXED: SkippedDevice[] = [
  skip('bf09', 'Abajur do quarto', 'exists'),
  skip('t1', 'Tomada da sala', 'not_a_light'),
  skip('s1', 'Sensor da porta', 'sub_device'),
  skip('v1', 'Lâmpada da varanda', 'no_local_key'),
  skip('', '', 'invalid'),
]

describe('header', () => {
  it('"Lâmpadas encontradas", step 2 of 2, and no "Voltar"', () => {
    show(result('created', TWO))
    const header = screen.getByRole('banner')
    expect(within(header).getByRole('heading', { level: 1, name: 'Lâmpadas encontradas' }))
    expect(within(header).getByText('Passo 2 de 2 · resultado')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Voltar' })).toBeNull()
  })
})

describe('screens', () => {
  it('created, no skips (cG7): the imported list and "Ir para a casa"', async () => {
    show(result('created', TWO))
    expect(headline().textContent).toBe('2 lâmpadas importadas')
    expect(
      screen.getByText(
        'Todas foram para o cômodo “Casa”. Depois você reorganiza no editor de YAML.',
      ),
    ).toBeTruthy()
    expect(screen.getByRole('list', { name: 'Lâmpadas importadas' })).toBeTruthy()
    expect(screen.queryAllByRole('region')).toHaveLength(0)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(buttons()).toEqual(['Ir para a casa'])
    await userEvent.click(screen.getByRole('button', { name: 'Ir para a casa' }))
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('created, with skips (a2KW): imported, then Já cadastradas, then the discards', () => {
    show(result('created', [device('bf01')], MIXED))
    expect(headline().textContent).toBe('1 lâmpada importada')
    expect(
      screen.getByText(
        'Elas foram para o cômodo “Casa”. Depois você reorganiza no editor de YAML.',
      ),
    ).toBeTruthy()
    const list = screen.getByRole('list', { name: 'Lâmpadas importadas' })
    const existing = group('1 já estava cadastrada')
    const discards = group('4 ficaram de fora')
    expect(list.compareDocumentPosition(existing) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(
      existing.compareDocumentPosition(discards) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(within(existing).getByText('Continua como estava, sem mudanças.')).toBeTruthy()
    expect(within(existing).getByText('Abajur do quarto')).toBeTruthy()
    expect(within(existing).getByText('bf09')).toBeTruthy()
    expect(
      within(discards).getByText('Não foram salvos. O motivo de cada um está abaixo.'),
    ).toBeTruthy()
    expect(within(discards).queryByText('Abajur do quarto')).toBeNull()
    expect(buttons()).toEqual(['Ir para a casa'])
  })

  it('discards: each name with its pt-BR reason, an empty name reads "Sem nome"', () => {
    show(result('created', [device('bf01')], MIXED))
    const rows = within(group('4 ficaram de fora')).getAllByRole('listitem')
    expect(rows.map((row) => [...row.querySelectorAll('p')].map((p) => p.textContent))).toEqual([
      ['Tomada da sala', 'Não é uma lâmpada'],
      ['Sensor da porta', 'Ligada por um hub, sem acesso direto na rede'],
      ['Lâmpada da varanda', 'A Tuya Cloud não enviou a chave local'],
      ['Sem nome', 'A Tuya Cloud não enviou o ID'],
    ])
  })

  it('one discard: the singular title and caption', () => {
    show(result('created', TWO, [skip('t1', 'Tomada', 'not_a_light')]))
    const discards = group('1 ficou de fora')
    expect(within(discards).getByText('Não foi salvo. O motivo está abaixo.')).toBeTruthy()
  })

  it('re-import (b3BW): "Nenhuma lâmpada nova" with only Já cadastradas', async () => {
    const existing = [
      skip('bf01', 'Luminária do teto', 'exists'),
      skip('bf02', 'Abajur', 'exists'),
      skip('bf03', 'Fita de LED', 'exists'),
    ]
    show(result('exists', [], existing))
    expect(headline().textContent).toBe('Nenhuma lâmpada nova')
    expect(
      screen.getByText(
        'Todas as lâmpadas desta conta já estavam cadastradas. Nada mudou na sua casa.',
      ),
    ).toBeTruthy()
    expect(screen.queryByRole('list', { name: 'Lâmpadas importadas' })).toBeNull()
    expect(screen.getAllByRole('region')).toHaveLength(1)
    expect(within(group('3 já estavam cadastradas')).getAllByRole('listitem')).toHaveLength(3)
    expect(buttons()).toEqual(['Ir para a casa'])
    await userEvent.click(screen.getByRole('button', { name: 'Ir para a casa' }))
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('re-import with other skips also lists the discards', () => {
    show(result('created', [], [skip('bf01', 'A', 'exists'), skip('t1', 'Tomada', 'not_a_light')]))
    expect(headline().textContent).toBe('Nenhuma lâmpada nova')
    expect(group('1 já estava cadastrada')).toBeTruthy()
    expect(group('1 ficou de fora')).toBeTruthy()
  })

  it.each([
    [
      '(a) created, all exists',
      result('created', [], [skip('bf01', 'A', 'exists'), skip('bf02', 'B', 'exists')]),
      'Todas as lâmpadas desta conta já estavam cadastradas. O cômodo “Casa” foi criado com elas.',
      null,
    ],
    [
      '(b) exists, only discards',
      result(
        'exists',
        [],
        [skip('t1', 'Tomada', 'not_a_light'), skip('s1', 'Sensor', 'sub_device')],
      ),
      'A conta tem dispositivos, mas nenhum pôde ser usado na rede local. Nada mudou na sua casa.',
      '2 dispositivos ficaram de fora',
    ],
    [
      "(b') created, only discards",
      result('created', [], [skip('t1', 'Tomada', 'not_a_light')]),
      'A conta tem dispositivos, mas nenhum pôde ser usado na rede local. O cômodo “Casa” foi criado com as lâmpadas que você já tinha.',
      '1 dispositivo ficou de fora',
    ],
    [
      '(c) created, nothing returned',
      result('created', []),
      'A Tuya Cloud não devolveu nenhum dispositivo desta conta. O cômodo “Casa” foi criado com as lâmpadas que você já tinha.',
      null,
    ],
    [
      '(c) exists, nothing returned',
      result('exists', []),
      'A Tuya Cloud não devolveu nenhum dispositivo desta conta. Nada mudou na sua casa.',
      null,
    ],
  ] as [string, CloudImportResult, string, string | null][])(
    'nothing new, %s: its body, the discard wording and only "Ir para a casa"',
    async (_, value, body, discards) => {
      show(value)
      expect(headline().textContent).toBe('Nenhuma lâmpada nova')
      expect(headline().nextElementSibling?.textContent).toBe(body)
      if (discards) {
        const region = group(discards)
        expect(within(region).getByRole('heading', { level: 3 }).textContent).toBe(discards)
      } else {
        expect(screen.queryByText(/ficaram de fora|ficou de fora/)).toBeNull()
      }
      expect(screen.queryByRole('alert')).toBeNull()
      expect(buttons()).toEqual(['Ir para a casa'])
      await userEvent.click(screen.getByRole('button', { name: 'Ir para a casa' }))
      expect(onDone).toHaveBeenCalledTimes(1)
    },
  )

  it('failed with nothing on the screen also uses the devices wording', () => {
    show(result('failed', [], [skip('t1', 'Tomada', 'not_a_light')]))
    expect(group('1 dispositivo ficou de fora')).toBeTruthy()
  })

  it('config kept (b3EB): the headline, a notice instead of the body', () => {
    show(result('exists', TWO))
    expect(headline().textContent).toBe('2 lâmpadas importadas')
    const alert = screen.getByRole('alert')
    expect(within(alert).getByText('Sua configuração foi mantida')).toBeTruthy()
    expect(
      within(alert).getByText(
        'Já havia um config.yaml. Coloque as novas lâmpadas em um cômodo no editor de YAML.',
      ),
    ).toBeTruthy()
    expect(alert.className).toMatch(/--color-accent\)_14%/)
    expect(headline().parentElement?.className).toMatch(/(^|\s)gap-4(\s|$)/)
    expect(screen.queryByText(/foram para o cômodo/)).toBeNull()
    expect(buttons()).toEqual(['Ir para a casa'])
  })

  it.each([
    [4, '4 lâmpadas importadas'],
    [0, 'Nenhuma lâmpada nova'],
  ])(
    'failed with %i imported (a2Q4): the lists stay, a danger alert, "Tentar de novo"',
    async (n, title) => {
      const imported = [TWO[0]!, TWO[1]!, device('bf03'), device('bf04')].slice(0, n)
      show(result('failed', imported, [skip('bf09', 'X', 'exists')]))
      expect(headline().textContent).toBe(title)
      expect(
        screen.getByText('As lâmpadas foram salvas, mas o cômodo “Casa” não foi criado.'),
      ).toBeTruthy()
      if (n > 0) expect(screen.getByRole('list', { name: 'Lâmpadas importadas' })).toBeTruthy()
      expect(group('1 já estava cadastrada')).toBeTruthy()
      const alert = screen.getByRole('alert')
      expect(within(alert).getByText('Não foi possível criar a configuração')).toBeTruthy()
      expect(
        within(alert).getByText(
          'Tente de novo: as lâmpadas já salvas são mantidas e o cômodo “Casa” é criado.',
        ),
      ).toBeTruthy()
      expect(alert.className).toMatch(/--color-danger\)_14%/)
      const retry = screen.getByRole('button', { name: 'Tentar de novo' })
      expect(alert.compareDocumentPosition(retry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(alert.parentElement?.className).toMatch(/(^|\s)gap-4(\s|$)/)
      expect(buttons()).toEqual(['Tentar de novo'])
      await userEvent.click(retry)
      expect(onRetry).toHaveBeenCalledTimes(1)
      expect(onDone).not.toHaveBeenCalled()
    },
  )

  it('nothing usable (a2NQ): the devices wording, manual first, another account second', async () => {
    show(
      result(
        'skipped',
        [],
        [
          skip('t1', 'Tomada da sala', 'not_a_light'),
          skip('s1', 'Sensor da porta', 'sub_device'),
          skip('v1', 'Lâmpada da varanda', 'no_local_key'),
        ],
      ),
    )
    expect(headline().textContent).toBe('Nenhuma lâmpada importada')
    expect(
      screen.getByText(
        'A conta tem dispositivos, mas nenhum pôde ser usado na rede local. Cadastre uma lâmpada manualmente ou tente outra conta.',
      ),
    ).toBeTruthy()
    expect(within(group('3 dispositivos ficaram de fora')).getAllByRole('listitem')).toHaveLength(3)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(buttons()).toEqual(['Cadastrar manualmente', 'Tentar outra conta'])
    const manual = screen.getByRole('button', { name: 'Cadastrar manualmente' })
    const other = screen.getByRole('button', { name: 'Tentar outra conta' })
    hasClass(manual, 'bg-accent')
    hasClass(other, 'bg-surface', 'text-foreground')
    expect(manual.parentElement?.className).toMatch(/(^|\s)gap-3(\s|$)/)
    await userEvent.click(manual)
    expect(onManual).toHaveBeenCalledTimes(1)
    await userEvent.click(other)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('one unusable device: "1 dispositivo ficou de fora"', () => {
    show(result('skipped', [], [skip('t1', 'Tomada', 'not_a_light')]))
    expect(group('1 dispositivo ficou de fora')).toBeTruthy()
  })

  it('nothing found (b3AM): the region hint, then retry first and manual second', async () => {
    show(result('skipped', []))
    expect(headline().textContent).toBe('Nenhum dispositivo encontrado')
    expect(
      screen.getByText(
        'A Tuya Cloud aceitou as credenciais, mas não devolveu nenhum dispositivo desta conta.',
      ),
    ).toBeTruthy()
    expect(screen.queryAllByRole('list')).toHaveLength(0)
    const alert = screen.getByRole('alert')
    expect(within(alert).getByText('Confira a região')).toBeTruthy()
    expect(
      within(alert).getByText('Ela precisa ser a mesma do data center do seu projeto na Tuya.'),
    ).toBeTruthy()
    expect(alert.className).toMatch(/--color-accent\)_14%/)
    expect(alert.parentElement?.className).toMatch(/(^|\s)gap-4(\s|$)/)
    expect(buttons()).toEqual(['Tentar de novo', 'Cadastrar manualmente'])
    hasClass(screen.getByRole('button', { name: 'Tentar de novo' }), 'bg-accent')
    hasClass(screen.getByRole('button', { name: 'Cadastrar manualmente' }), 'bg-surface')
    await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    await userEvent.click(screen.getByRole('button', { name: 'Cadastrar manualmente' }))
    expect(onManual).toHaveBeenCalledTimes(1)
  })

  it('the region hint shows only when nothing was imported nor skipped', () => {
    show(result('skipped', [], [skip('t1', 'Tomada', 'not_a_light')]))
    expect(screen.queryByText('Confira a região')).toBeNull()
  })

  it('never renders a local key', () => {
    show(result('created', TWO, MIXED))
    expect(document.body.innerHTML).not.toContain('LOCAL-KEY-SENTINEL')
  })
})

// tailwind-merge (`cn`) takes the custom sizes for colors and drops one when
// both meet: each text keeps its size token next to its color token.
describe('sizes and tokens (Paper)', () => {
  beforeEach(() => show(result('created', TWO, MIXED)))

  it('summary: headline 30/36 bold, body 15/22 muted, 28/24/8 padding, gap 6', () => {
    hasClass(headline(), 'text-headline', 'leading-9', 'font-bold', 'tracking-[-0.02em]')
    hasClass(headline(), 'text-foreground')
    const body = screen.getByText(/Elas foram para o cômodo/)
    hasClass(body, 'text-body', 'leading-[22px]', 'text-muted')
    hasClass(headline().parentElement!, 'pt-7', 'px-6', 'pb-2', 'gap-1.5', 'lg:px-0')
  })

  it('imported rows: 64px, top border, name 15/18 medium, mono id 12/16 muted, accent check', () => {
    const list = screen.getByRole('list', { name: 'Lâmpadas importadas' })
    hasClass(list, 'pt-3', 'px-6', 'lg:px-0')
    const row = within(list).getAllByRole('listitem')[0]!
    hasClass(row, 'h-16', 'gap-3', 'border-t', 'border-border')
    const name = within(row).getByText('Luminária do teto')
    hasClass(name, 'text-body', 'leading-[18px]', 'font-medium', 'text-foreground')
    hasClass(name.parentElement!, 'min-w-0')
    const id = within(row).getByText('bf01')
    hasClass(id, 'font-mono', 'text-[12px]', 'leading-4', 'text-muted')
    const mark = row.querySelector('svg')!
    expect(mark.getAttribute('class')).toMatch(/lucide-check(\s|$)/)
    expect(mark.getAttribute('width')).toBe('14')
    expect(mark.getAttribute('stroke-width')).toBe('3')
    expect(mark.getAttribute('class')).toMatch(/(^|\s)text-on-accent(\s|$)/)
    hasClass(mark.parentElement!, 'size-6', 'rounded-[12px]', 'bg-accent')
  })

  it('groups: 28 on top, title 15/20 semibold, caption 13/18 muted, 12 below, gap 4', () => {
    for (const name of ['1 já estava cadastrada', '4 ficaram de fora']) {
      const region = group(name)
      hasClass(region, 'pt-7', 'px-6', 'lg:px-0')
      const title = within(region).getByRole('heading', { level: 3, name })
      hasClass(title, 'text-body', 'leading-5', 'font-semibold', 'text-foreground')
      const caption = title.nextElementSibling!
      hasClass(caption, 'text-caption', 'leading-[18px]', 'text-muted')
      hasClass(title.parentElement!, 'pb-3', 'gap-1')
    }
  })

  it('Já cadastrada rows: 64px with a muted circle-check 20 in the 24px slot', () => {
    const row = within(group('1 já estava cadastrada')).getByRole('listitem')
    hasClass(row, 'h-16', 'gap-3', 'border-t', 'border-border')
    hasClass(within(row).getByText('bf09'), 'font-mono', 'text-[12px]', 'leading-4', 'text-muted')
    const mark = row.querySelector('svg')!
    expect(mark.getAttribute('class')).toMatch(/lucide-circle-check(\s|$)/)
    expect(mark.getAttribute('width')).toBe('20')
    expect(mark.getAttribute('class')).toMatch(/(^|\s)text-muted(\s|$)/)
    hasClass(mark.parentElement!, 'size-6')
  })

  it('discard rows: min 60px, 10 block padding, reason 13/18 muted, circle-minus 20', () => {
    const row = within(group('4 ficaram de fora')).getAllByRole('listitem')[0]!
    hasClass(row, 'min-h-[60px]', 'py-2.5', 'gap-3', 'border-t', 'border-border')
    hasClass(within(row).getByText('Tomada da sala'), 'text-body', 'leading-[18px]', 'font-medium')
    hasClass(
      within(row).getByText('Não é uma lâmpada'),
      'text-caption',
      'leading-[18px]',
      'text-muted',
    )
    const mark = row.querySelector('svg')!
    expect(mark.getAttribute('class')).toMatch(/lucide-circle-minus(\s|$)/)
    expect(mark.getAttribute('width')).toBe('20')
    expect(mark.getAttribute('class')).toMatch(/(^|\s)text-muted(\s|$)/)
  })

  it('actions: 24 on top, 24 at the sides', () => {
    const actions = screen.getByRole('button', { name: 'Ir para a casa' }).parentElement!
    hasClass(actions, 'pt-6', 'px-6', 'lg:px-0')
  })
})

describe('SECONDARY_BUTTON', () => {
  it('keeps its 15px text size next to its foreground color', () => {
    const list = SECONDARY_BUTTON.split(/\s+/)
    for (const token of [
      'text-body',
      'text-foreground',
      'bg-surface',
      'h-[52px]',
      'rounded-[26px]',
    ])
      expect(list).toContain(token)
  })
})

// Paper: Onboarding / 3 Chave atualizada.
describe('lamps with a new key (updated)', () => {
  const UPDATED = [device('bf01', 'Luminária do teto')]
  const REST = [skip('bf02', 'Abajur', 'exists'), skip('bf03', 'Fita de LED', 'exists')]
  const follows = (a: Element, b: Element) =>
    expect(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

  it('only updated: their own group, above the ones already stored', () => {
    show({ imported: [], updated: UPDATED, skipped: REST, initial_config: 'exists' })
    expect(headline().textContent).toBe('Nenhuma lâmpada nova')
    expect(headline().nextElementSibling?.textContent).toBe(
      'Todas já estavam cadastradas. A chave de uma delas foi atualizada.',
    )
    const updated = group('1 teve a chave atualizada')
    expect(within(updated).getByText('A chave nova da Tuya já está salva.')).toBeTruthy()
    const row = within(updated).getByRole('listitem')
    expect([...row.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      'Luminária do teto',
      'bf01',
    ])
    hasClass(row, 'h-16')
    const mark = row.querySelector('svg')!
    expect(mark.getAttribute('class')).toMatch(/lucide-check(\s|$)/)
    hasClass(mark.parentElement!, 'size-6', 'rounded-[12px]', 'bg-accent')
    const existing = group('2 já estavam cadastradas')
    expect(within(existing).queryByText('Luminária do teto')).toBeNull()
    follows(updated, existing)
    expect(screen.queryByText(/Nada mudou/)).toBeNull()
    expect(buttons()).toEqual(['Ir para a casa'])
    expect(document.body.innerHTML).not.toContain('LOCAL-KEY-SENTINEL')
  })

  it('no other stored lamp: no "Já cadastradas" group, the discards keep their wording', () => {
    const skipped = [skip('t1', 'Tomada', 'not_a_light')]
    show({ imported: [], updated: UPDATED, skipped, initial_config: 'exists' })
    expect(screen.queryByText(/já estava cadastrada$/)).toBeNull()
    expect(group('1 ficou de fora')).toBeTruthy()
  })

  it.each(['created', 'exists'] as const)(
    'with imported ones (%s): the imported list, then the updated group',
    (initial_config) => {
      show({ imported: [device('bf09')], updated: UPDATED, skipped: [], initial_config })
      expect(headline().textContent).toBe('1 lâmpada importada')
      const list = screen.getByRole('list', { name: 'Lâmpadas importadas' })
      expect(within(list).getAllByRole('listitem')).toHaveLength(1)
      follows(list, group('1 teve a chave atualizada'))
    },
  )

  it('failed: the group stays, with the alert and "Tentar de novo"', () => {
    show({ imported: [], updated: UPDATED, skipped: [], initial_config: 'failed' })
    expect(group('1 teve a chave atualizada')).toBeTruthy()
    expect(
      within(screen.getByRole('alert')).getByText('Não foi possível criar a configuração'),
    ).toBeTruthy()
    expect(buttons()).toEqual(['Tentar de novo'])
  })
})
