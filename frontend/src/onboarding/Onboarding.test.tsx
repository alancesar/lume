// Onboarding steps: the welcome screen and its two choices, kept in
// history.state like the editor view, so the back gesture returns to welcome.

import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Onboarding } from './Onboarding'

const WELCOME = 'Vamos encontrar suas lâmpadas'
const CLOUD = /Importar da Tuya Cloud/
const MANUAL = /Cadastrar manualmente/

beforeEach(() => {
  window.history.replaceState(null, '')
  // The cloud step asks whether credentials are remembered: none.
  vi.stubGlobal(
    'fetch',
    async () => new Response(JSON.stringify({ saved: false, region: null }), { status: 200 }),
  )
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function popTo(state: unknown) {
  act(() => {
    window.history.replaceState(state, '')
    window.dispatchEvent(new PopStateEvent('popstate', { state }))
  })
}

describe('welcome screen', () => {
  it('shows the copy, both choices and the credentials note', () => {
    render(<Onboarding onDone={() => {}} />)
    expect(screen.getByText('BEM-VINDO')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1, name: WELCOME })).toBeTruthy()
    expect(screen.getByText('Depois de importar, tudo funciona só na sua rede local.')).toBeTruthy()

    const cloud = screen.getByRole('button', { name: CLOUD })
    expect(cloud.textContent).toContain('Recomendado')
    expect(cloud.textContent).toContain('Traz todas as suas lâmpadas de uma vez.')
    const manual = screen.getByRole('button', { name: MANUAL })
    expect(manual.textContent).toContain('Informe o ID e a chave de cada lâmpada.')
    expect(manual.textContent).not.toContain('Recomendado')

    expect(
      screen.getByText('As credenciais da Tuya Cloud só ficam salvas se você escolher.'),
    ).toBeTruthy()
  })
})

describe('onboarding steps', () => {
  it.each([
    ['cloud', CLOUD, 'Importar da Tuya Cloud', 'Importar lâmpadas'],
    ['manual', MANUAL, 'Cadastro manual', 'Adicionar lâmpada'],
  ] as [string, RegExp, string, string][])(
    '%s: the choice opens its step and "Voltar" returns to welcome',
    async (step, choice, title, action) => {
      render(<Onboarding onDone={() => {}} />)
      const push = vi.spyOn(window.history, 'pushState')
      const back = vi.spyOn(window.history, 'back').mockImplementation(() => popTo(null))
      await userEvent.click(screen.getByRole('button', { name: choice }))
      expect(push).toHaveBeenCalledWith({ onboarding: step }, '')
      expect(screen.getByRole('heading', { level: 1, name: title })).toBeTruthy()
      expect(await screen.findByRole('button', { name: action })).toBeTruthy()
      expect(screen.queryByRole('heading', { name: WELCOME })).toBeNull()

      await userEvent.click(screen.getByRole('button', { name: 'Voltar' }))
      expect(back).toHaveBeenCalledTimes(1)
      expect(screen.getByRole('heading', { name: WELCOME })).toBeTruthy()
    },
  )

  it('the browser back gesture returns to welcome', async () => {
    render(<Onboarding onDone={() => {}} />)
    await userEvent.click(screen.getByRole('button', { name: CLOUD }))
    popTo(null)
    expect(screen.getByRole('heading', { name: WELCOME })).toBeTruthy()
  })

  it('after a reload on a step, "Voltar" clears the entry instead of leaving the app', async () => {
    window.history.replaceState({ onboarding: 'manual' }, '')
    const back = vi.spyOn(window.history, 'back')
    render(<Onboarding onDone={() => {}} />)
    expect(screen.getByRole('heading', { level: 1, name: 'Cadastro manual' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Voltar' }))
    expect(back).not.toHaveBeenCalled()
    expect(window.history.state).toBeNull()
    expect(screen.getByRole('heading', { name: WELCOME })).toBeTruthy()
  })

  it('cloud result "Cadastrar manualmente" swaps the entry for the manual step', async () => {
    vi.stubGlobal(
      'fetch',
      async (input: RequestInfo | URL) =>
        new Response(
          JSON.stringify(
            String(input) === '/api/onboarding/credentials'
              ? { saved: false, region: null }
              : { imported: [], updated: [], skipped: [], initial_config: 'skipped' },
          ),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
    )
    render(<Onboarding onDone={() => {}} />)
    await userEvent.click(screen.getByRole('button', { name: CLOUD }))
    await userEvent.type(await screen.findByLabelText('Access ID'), 'id')
    await userEvent.type(screen.getByLabelText('Access Secret'), 'secret')
    await userEvent.selectOptions(screen.getByLabelText('Região'), 'eu')
    await userEvent.click(screen.getByRole('button', { name: 'Importar lâmpadas' }))
    const push = vi.spyOn(window.history, 'pushState')
    const replace = vi.spyOn(window.history, 'replaceState')
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => popTo(null))
    await userEvent.click(await screen.findByRole('button', { name: 'Cadastrar manualmente' }))
    expect(replace).toHaveBeenCalledWith({ onboarding: 'manual' }, '')
    expect(push).not.toHaveBeenCalled()
    expect(window.history.state).toStrictEqual({ onboarding: 'manual' })
    expect(screen.getByRole('heading', { level: 1, name: 'Cadastro manual' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Adicionar lâmpada' })).toBeTruthy()

    // The cloud entry was pushed from welcome, so "Voltar" goes back over it.
    await userEvent.click(screen.getByRole('button', { name: 'Voltar' }))
    expect(back).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { name: WELCOME })).toBeTruthy()
  })

  it('an unknown history entry shows welcome', () => {
    window.history.replaceState({ onboarding: 'nope' }, '')
    render(<Onboarding onDone={() => {}} />)
    expect(screen.getByRole('heading', { name: WELCOME })).toBeTruthy()
  })
})
