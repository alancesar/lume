import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeGroup, makeLamp } from '@/test/light'
import { lampLight, type Light } from './light'
import { LightCard, type LightCardProps } from './LightCard'

afterEach(cleanup)

function setup(light: Light) {
  const onOpen = vi.fn<LightCardProps['onOpen']>()
  const onCommand = vi.fn<LightCardProps['onCommand']>()
  const view = render(<LightCard light={light} onOpen={onOpen} onCommand={onCommand} />)
  return { ...view, onOpen, onCommand, user: userEvent.setup() }
}

const power = () => screen.getByRole<HTMLButtonElement>('button', { name: /^(Apagar|Acender) / })
const footer = () => screen.getByRole('button', { name: /lâmpada/ })
const brightness = () => screen.getByRole('slider', { name: 'Brilho' })

describe('LightCard', () => {
  it('turns the whole group off when any lamp is lit, and on when none is', async () => {
    const light = makeGroup(makeLamp('a'), makeLamp('b', { power: false }))
    const { user, onCommand } = setup(light)
    await user.click(power())
    expect(onCommand).toHaveBeenCalledWith(light, { power: false })
    cleanup()
    const dark = makeGroup(makeLamp('a', { power: false }))
    const off = setup(dark)
    expect(power().getAttribute('aria-pressed')).toBe('false')
    await off.user.click(power())
    expect(off.onCommand).toHaveBeenCalledWith(dark, { power: true })
  })

  it('sends the brightness of the whole light', async () => {
    const light = makeGroup(makeLamp('a'), makeLamp('b'))
    const { user, onCommand } = setup(light)
    brightness().focus()
    await user.keyboard('{ArrowRight}')
    expect(onCommand).toHaveBeenCalledWith(light, { brightness: 100 })
  })

  it('opens the sheet from the name and from the light button, without a command', async () => {
    const { user, onOpen, onCommand } = setup(makeGroup(makeLamp('a')))
    await user.click(screen.getByRole('button', { name: /^Teto/ }))
    await user.click(screen.getByRole('button', { name: 'Ajustar luz de Teto' }))
    expect(onOpen.mock.calls).toEqual([['group:teto'], ['group:teto']])
    expect(onCommand).not.toHaveBeenCalled()
  })

  it('names the temperature, or "Personalizada" with a color', () => {
    setup(makeGroup(makeLamp('a', { color_temp: 0 })))
    expect(screen.getByText('Quente')).toBeTruthy()
    cleanup()
    setup(makeGroup(makeLamp('a', { mode: 'color', color: { h: 200, s: 80 } })))
    expect(screen.getByText('Personalizada')).toBeTruthy()
    expect(screen.queryByText('Neutra')).toBeNull()
  })

  it('brightness only: no sheet to open, just brightness and power (Paper: "Só brilho")', async () => {
    const dim = { supports_color: false, supports_color_temp: false }
    const light = makeGroup(makeLamp('a', dim), makeLamp('b', dim))
    const { user, container, onOpen, onCommand } = setup(light)
    expect(screen.getByRole('heading', { name: 'Teto' })).toBeTruthy()
    expect(screen.getByText('Só brilho')).toBeTruthy()
    expect(container.querySelector('[aria-haspopup="dialog"]')).toBeNull()
    await user.click(screen.getByText('Teto'))
    expect(onOpen).not.toHaveBeenCalled()
    const fill = container.querySelector<HTMLElement>('[data-part="fill"]')!
    expect(fill.style.getPropertyValue('--tone')).toBe('var(--color-temp-0)')
    brightness().focus()
    await user.keyboard('{ArrowRight}')
    expect(onCommand).toHaveBeenCalledWith(light, { brightness: 100 })
    await user.click(power())
    expect(onCommand).toHaveBeenLastCalledWith(light, { power: false })
  })

  it('brightness only and offline says so', () => {
    const dim = { supports_color: false, supports_color_temp: false, online: false }
    setup(lampLight(makeLamp('a', dim)))
    expect(screen.queryByText('Só brilho')).toBeNull()
    expect(screen.getAllByText('Offline').length).toBeGreaterThan(0)
  })

  it('color without temperature: "Branco" instead of a temperature name', () => {
    setup(makeGroup(makeLamp('a', { supports_color_temp: false })))
    expect(screen.getByText('Branco')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ajustar luz de Teto' })).toBeTruthy()
  })

  it('hints only at mixed brightness, never at mixed temperatures', () => {
    setup(makeGroup(makeLamp('a', { brightness: 25 }), makeLamp('b')))
    expect(screen.getByRole('button', { name: /brilhos diferentes/ })).toBeTruthy()
    cleanup()
    setup(makeGroup(makeLamp('a', { color_temp: 0 }), makeLamp('b')))
    expect(screen.queryByRole('button', { name: /diferentes/ })).toBeNull()
  })

  it('lists the lamps on demand, with their status and nothing to press', async () => {
    const { user } = setup(
      makeGroup(makeLamp('a'), makeLamp('b', { power: false }), makeLamp('c', { online: false })),
    )
    expect(screen.queryByRole('list')).toBeNull()
    expect(footer().getAttribute('aria-expanded')).toBe('false')
    await user.click(footer())
    expect(footer().getAttribute('aria-expanded')).toBe('true')
    const items = within(screen.getByRole('list')).getAllByRole('listitem')
    expect(items.map((item) => item.textContent)).toEqual(['aAcesa', 'bApagada', 'cOffline'])
    expect(within(screen.getByRole('list')).queryByRole('button')).toBeNull()
    await user.click(footer())
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('shows the real color of a lit lamp in the list', async () => {
    const { user, container } = setup(
      makeGroup(makeLamp('a', { mode: 'color', color: { h: 0, s: 100 } }), makeLamp('b')),
    )
    await user.click(footer())
    const tones = [...container.querySelectorAll<HTMLElement>('[data-part="lamp-tone"]')].map(
      (el) => el.style.getPropertyValue('--tone'),
    )
    expect(tones).toEqual(['hsl(0 100% 50%)', 'var(--color-accent)'])
  })

  it('a lamp without a group has no footer', () => {
    setup(lampLight(makeLamp('abajur')))
    expect(screen.getByRole('heading', { name: 'abajur' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /lâmpada/ })).toBeNull()
  })

  it('all offline: controls disabled, but the list still opens', async () => {
    const { user, onOpen, onCommand } = setup(
      makeGroup(makeLamp('a', { online: false }), makeLamp('b', { online: false, brightness: 1 })),
    )
    expect(power().disabled).toBe(true)
    expect(brightness().getAttribute('aria-disabled')).toBe('true')
    expect(screen.queryByRole('button', { name: /diferentes/ })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Ajustar luz de Teto' }))
    await user.click(power())
    expect(onOpen).not.toHaveBeenCalled()
    expect(onCommand).not.toHaveBeenCalled()
    await user.click(footer())
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
  })
})
