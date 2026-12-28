import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Lamp } from '@/api/types'
import { makeGroup, makeLamp } from '@/test/light'
import type { Light } from './light'
import { LightSheet, type LightSheetProps } from './LightSheet'

afterEach(cleanup)

function setup(light: Light, desktop = false) {
  const onClose = vi.fn<() => void>()
  const onCommand = vi.fn<LightSheetProps['onCommand']>()
  const view = render(
    <LightSheet
      light={light}
      roomName="Sala"
      desktop={desktop}
      onClose={onClose}
      onCommand={onCommand}
    />,
  )
  return { ...view, onClose, onCommand, user: userEvent.setup() }
}

const one = (patch: Partial<Lamp> = {}) => makeGroup(makeLamp('a', patch))
const slider = (name: string) => screen.queryByRole('slider', { name })
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })

describe('dialog', () => {
  it('is named after the light, says who it reaches and takes the focus', () => {
    setup(makeGroup(makeLamp('a'), makeLamp('b'), makeLamp('c', { online: false })))
    const dialog = screen.getByRole('dialog', { name: 'Luz · Teto' })
    expect(within(dialog).getByText('Vale para as 2 online · 1 offline')).toBeTruthy()
    expect(document.activeElement).toBe(dialog)
  })

  it('closes with Fechar, Esc and a press on the scrim, not inside', async () => {
    const { user, onClose, container } = setup(one())
    await user.click(screen.getByText('BRILHO'))
    expect(onClose).not.toHaveBeenCalled()
    await user.click(button('Fechar'))
    expect(onClose).toHaveBeenCalledTimes(1)
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(2)
    await user.click(container.querySelector('[data-part="scrim"]')!)
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('a drag that starts inside and ends on the scrim does not close it', () => {
    const { onClose, container } = setup(one())
    fireEvent.pointerDown(screen.getByText('BRILHO'))
    fireEvent.click(container.querySelector('[data-part="scrim"]')!)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('mobile: pulling the header down closes it; a short pull goes back', () => {
    const { onClose, container } = setup(one())
    const handle = container.querySelector('[data-part="handle"]')!
    const pull = (to: number) => {
      fireEvent.pointerDown(handle, { clientY: 100, pointerId: 1 })
      fireEvent.pointerMove(handle, { clientY: to, pointerId: 1 })
      fireEvent.pointerUp(handle, { clientY: to, pointerId: 1 })
    }
    pull(150)
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog').style.transform).toBe('')
    pull(220)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('desktop: has no handle to pull', () => {
    const { onClose, container } = setup(one(), true)
    const handle = container.querySelector('[data-part="handle"]')!
    fireEvent.pointerDown(handle, { clientY: 100, pointerId: 1 })
    fireEvent.pointerUp(handle, { clientY: 400, pointerId: 1 })
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('white mode', () => {
  it('shows brightness and temperature, and sends their steps', async () => {
    const light = one()
    const { user, onCommand } = setup(light)
    expect(slider('Cor')).toBeNull()
    expect(screen.getByText('Leitura')).toBeTruthy()
    expect(screen.getByText('Neutra')).toBeTruthy()
    slider('Brilho')!.focus()
    await user.keyboard('{ArrowRight}')
    expect(onCommand).toHaveBeenLastCalledWith(light, { brightness: 100 })
    slider('Temperatura')!.focus()
    await user.keyboard('{ArrowLeft}')
    expect(onCommand).toHaveBeenLastCalledWith(light, { color_temp: 25 })
  })

  it('has no temperature when a lamp does not support it', () => {
    setup(one({ supports_color_temp: false }))
    expect(slider('Brilho')).toBeTruthy()
    expect(slider('Temperatura')).toBeNull()
    expect(screen.queryByText('TEMPERATURA')).toBeNull()
    expect(button('Cor')).toBeTruthy()
  })

  it('fills the brightness slider with the temperature step color', () => {
    const { container } = setup(one({ color_temp: 75 }))
    const fill = container.querySelector<HTMLElement>('[data-part="fill"]')!
    expect(fill.style.getPropertyValue('--tone')).toBe('var(--color-temp-75)')
  })
})

describe('color mode', () => {
  const blue = { mode: 'color', color: { h: 200, s: 100 } } as const

  it('shows the wheel instead of the temperature, and sends whole numbers', async () => {
    const light = one(blue)
    const { user, onCommand } = setup(light)
    expect(slider('Temperatura')).toBeNull()
    expect(screen.getByText('Matiz 200° · Saturação 100%')).toBeTruthy()
    slider('Cor')!.focus()
    await user.keyboard('{ArrowRight}')
    expect(onCommand).toHaveBeenLastCalledWith(light, { color: { h: 205, s: 100 } })
  })

  it('clamps the brightness fill lightness, the wheel keeps the real color', () => {
    const { container } = setup(one(blue))
    const tone = (part: string) =>
      container
        .querySelector<HTMLElement>(`[data-part="${part}"]`)!
        .style.getPropertyValue('--tone')
    expect(tone('fill')).toBe('hsl(200 100% 60%)')
    expect(tone('preview')).toBe('hsl(200 100% 50%)')
  })
})

describe('mode toggle', () => {
  it('"Cor" sends the last color, or {h:30, s:100} when there is none', async () => {
    const fresh = one()
    const first = setup(fresh)
    expect(button('Branco').getAttribute('aria-pressed')).toBe('true')
    await first.user.click(button('Cor'))
    expect(first.onCommand).toHaveBeenLastCalledWith(fresh, { color: { h: 30, s: 100 } })
    cleanup()
    const used = one({ last_color: { h: 200, s: 40 } })
    const second = setup(used)
    await second.user.click(button('Cor'))
    expect(second.onCommand).toHaveBeenLastCalledWith(used, { color: { h: 200, s: 40 } })
  })

  it('"Branco" sends the last temperature', async () => {
    const light = one({ mode: 'color', color: { h: 1, s: 2 }, color_temp: 25 })
    const { user, onCommand } = setup(light)
    await user.click(button('Branco'))
    expect(onCommand).toHaveBeenLastCalledWith(light, { color_temp: 25 })
  })

  it('pressing the current mode sends nothing', async () => {
    const { user, onCommand } = setup(one())
    await user.click(button('Branco'))
    expect(onCommand).not.toHaveBeenCalled()
  })

  it('is hidden when a lamp of the group has no color', () => {
    setup(
      makeGroup(
        makeLamp('a', { mode: 'color', color: { h: 1, s: 2 } }),
        makeLamp('b', { supports_color: false }),
      ),
    )
    expect(screen.queryByRole('group', { name: 'Modo' })).toBeNull()
    expect(slider('Cor')).toBeNull()
    expect(slider('Temperatura')).toBeTruthy()
  })
})

describe('mixed values', () => {
  it('hints at the brightness and the temperature that differ', () => {
    setup(makeGroup(makeLamp('a', { brightness: 1, color_temp: 0 }), makeLamp('b')))
    expect(button(/brilhos diferentes/)).toBeTruthy()
    expect(button(/temperaturas diferentes/)).toBeTruthy()
  })

  it('hints at the colors that differ', () => {
    setup(
      makeGroup(
        makeLamp('a', { mode: 'color', color: { h: 1, s: 2 } }),
        makeLamp('b', { mode: 'color', color: { h: 90, s: 2 } }),
      ),
    )
    expect(button(/cores diferentes/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /brilhos diferentes/ })).toBeNull()
  })

  it('the tooltip opens with a tap; Esc closes it first, then the sheet', async () => {
    const { user, onClose } = setup(makeGroup(makeLamp('a', { brightness: 1 }), makeLamp('b')))
    expect(screen.queryByRole('tooltip')).toBeNull()
    await user.click(button(/brilhos diferentes/))
    expect(screen.getByRole('tooltip').textContent).toBe(
      'As lâmpadas têm brilhos diferentes. Mover o controle iguala todas.',
    )
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a press elsewhere closes the tooltip', async () => {
    const { user } = setup(makeGroup(makeLamp('a', { brightness: 1 }), makeLamp('b')))
    await user.click(button(/brilhos diferentes/))
    await user.click(screen.getByText('TEMPERATURA'))
    expect(screen.queryByRole('tooltip')).toBeNull()
  })
})

describe('off and offline', () => {
  it('off: dimmed but editable', async () => {
    const light = one({ power: false })
    const { user, onCommand, container } = setup(light)
    expect(container.querySelector<HTMLElement>('[data-part="fill"]')!.style.opacity).toBe('0.3')
    const temperature = slider('Temperatura')!
    const tone = temperature.querySelector<HTMLElement>('[data-part="thumb"] > span')!
    expect(tone.style.getPropertyValue('--tone')).toBe('var(--color-muted)')
    temperature.focus()
    await user.keyboard('{ArrowRight}')
    expect(onCommand).toHaveBeenLastCalledWith(light, { color_temp: 75 })
  })

  it('offline while open: every control disabled, and no hints', async () => {
    const { user, onCommand } = setup(
      makeGroup(makeLamp('a', { online: false }), makeLamp('b', { online: false, brightness: 1 })),
    )
    expect(screen.getByText('Todas offline')).toBeTruthy()
    expect(slider('Brilho')!.getAttribute('aria-disabled')).toBe('true')
    expect(slider('Temperatura')!.getAttribute('aria-disabled')).toBe('true')
    expect(button('Cor').disabled).toBe(true)
    expect(screen.queryByRole('button', { name: /diferentes/ })).toBeNull()
    slider('Brilho')!.focus()
    await user.keyboard('{ArrowRight}')
    await user.click(button('Cor'))
    expect(onCommand).not.toHaveBeenCalled()
  })
})
