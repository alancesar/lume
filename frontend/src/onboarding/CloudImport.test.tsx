// The Tuya Cloud step (Paper: Onboarding / 2 Tuya Cloud): the credentials form,
// its client validation (backend limits: 1–128 chars, not blank) and the header.

import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CloudImport } from './CloudImport'

const fetchMock = vi.fn<typeof fetch>()
let onBack: ReturnType<typeof vi.fn<() => void>>
let onDone: ReturnType<typeof vi.fn<() => void>>

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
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

function renderForm() {
  render(<CloudImport onBack={onBack} onDone={onDone} />)
}

const accessId = () => screen.getByLabelText('Access ID')
const secret = () => screen.getByLabelText('Access Secret')
const region = () => screen.getByLabelText('Região')
const submit = () => screen.getByRole('button', { name: 'Importar lâmpadas' })

describe('credentials form', () => {
  it('shows the header, the three fields, the button and the note', () => {
    renderForm()
    const header = screen.getByRole('banner')
    expect(within(header).getByRole('heading', { level: 1, name: 'Importar da Tuya Cloud' }))
    expect(within(header).getByText('Passo 1 de 2 · credenciais')).toBeTruthy()
    expect(header.className).toMatch(/\bpt-3\b/)
    expect(header.className).toMatch(/\bpx-6\b/)

    expect(accessId().getAttribute('type')).toBe('text')
    expect(accessId().className).toMatch(/font-mono/)
    expect(secret().getAttribute('type')).toBe('password')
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

  it('lists the Tuya regions in order, none chosen yet', () => {
    renderForm()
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

  it('"Voltar" goes back', async () => {
    renderForm()
    await userEvent.click(screen.getByRole('button', { name: 'Voltar' }))
    expect(onBack).toHaveBeenCalledTimes(1)
  })
})

describe('validation', () => {
  it('every empty field says "Preencha este campo." and nothing is sent', async () => {
    renderForm()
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
    renderForm()
    await userEvent.type(accessId(), '   ')
    await userEvent.click(submit())
    expect(accessId().getAttribute('aria-invalid')).toBe('true')
    expect(screen.getAllByText('Preencha este campo.')).toHaveLength(3)
  })

  it('an Access ID or Secret over 128 characters says "Use até 128 caracteres."', async () => {
    renderForm()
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

  it('the label of a field in error turns danger', async () => {
    renderForm()
    await userEvent.click(submit())
    expect(screen.getByText('Access ID', { selector: 'label' }).className).toMatch(/text-danger/)
  })

  it('128 characters are fine', async () => {
    renderForm()
    await userEvent.click(accessId())
    await userEvent.paste('a'.repeat(128))
    await userEvent.click(submit())
    expect(accessId().getAttribute('aria-invalid')).toBeNull()
  })
})
