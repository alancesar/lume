import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Lamp, LampCommand } from '@/api/types'
import { LampControl, LampControlSkeleton } from './LampControl'

afterEach(cleanup)

const teto: Lamp = {
  id: 'teto',
  name: 'Teto',
  online: true,
  power: true,
  brightness: 75,
  color_temp: 50,
  color: null,
  mode: 'white',
  supports_color: true,
  last_color: null,
}

function setup(patch: Partial<Lamp> = {}, variant: 'mobile' | 'desktop' = 'mobile') {
  const onCommand = vi.fn<(change: LampCommand) => void>()
  const onBack = vi.fn<() => void>()
  const view = render(
    <LampControl
      lamp={{ ...teto, ...patch }}
      roomName="Sala"
      variant={variant}
      onBack={onBack}
      onCommand={onCommand}
    />,
  )
  return { ...view, onCommand, onBack, user: userEvent.setup() }
}

const brightness = () => screen.getByRole('slider', { name: 'Brilho' })
const temperature = () => screen.queryByRole('slider', { name: 'Temperatura' })
const wheel = () => screen.queryByRole('slider', { name: 'Cor' })

describe('header', () => {
  it('shows the name, the room and the status', () => {
    setup()
    expect(screen.getByRole('heading', { name: 'Teto' })).toBeTruthy()
    expect(screen.getByText('Sala · online')).toBeTruthy()
  })

  it.each([
    [{ power: false }, 'Sala · apagada'],
    [{ online: false }, 'Sala · offline'],
    [{ online: false, power: false }, 'Sala · offline'],
  ])('status for %j is %s', (patch, text) => {
    setup(patch)
    expect(screen.getByText(text)).toBeTruthy()
  })

  it('mobile has a back button; desktop does not', async () => {
    const { user, onBack } = setup()
    await user.click(screen.getByRole('button', { name: 'Voltar' }))
    expect(onBack).toHaveBeenCalledTimes(1)
    cleanup()
    setup({}, 'desktop')
    expect(screen.queryByRole('button', { name: 'Voltar' })).toBeNull()
  })

  it('the power button toggles the lamp', async () => {
    const { user, onCommand } = setup()
    await user.click(screen.getByRole('button', { name: 'Apagar Teto' }))
    expect(onCommand).toHaveBeenCalledWith({ power: false })
    cleanup()
    const off = setup({ power: false })
    await off.user.click(screen.getByRole('button', { name: 'Acender Teto' }))
    expect(off.onCommand).toHaveBeenCalledWith({ power: true })
  })
})

describe('white mode', () => {
  it('shows the step names and the temperature, not the wheel', () => {
    setup()
    expect(screen.getByText('BRILHO')).toBeTruthy()
    expect(screen.getByText('Leitura')).toBeTruthy()
    expect(screen.getByText('TEMPERATURA')).toBeTruthy()
    expect(screen.getByText('Neutra')).toBeTruthy()
    expect(temperature()).toBeTruthy()
    expect(wheel()).toBeNull()
  })

  it('sends brightness and temperature steps', async () => {
    const { user, onCommand } = setup()
    brightness().focus()
    await user.keyboard('{ArrowRight}')
    expect(onCommand).toHaveBeenLastCalledWith({ brightness: 100 })
    temperature()!.focus()
    await user.keyboard('{ArrowLeft}')
    expect(onCommand).toHaveBeenLastCalledWith({ color_temp: 25 })
  })

  it('fills the brightness slider with the temperature step color', () => {
    const { container } = setup({ color_temp: 75 })
    const fill = container.querySelector<HTMLElement>('[data-part="fill"]')!
    expect(fill.style.getPropertyValue('--tone')).toBe('var(--color-temp-75)')
  })
})

describe('mode toggle', () => {
  it('shows Branco | Cor with the current mode pressed', () => {
    setup()
    const group = screen.getByRole('group', { name: 'Modo' })
    expect(within(group).getByRole('button', { name: 'Branco' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
    expect(within(group).getByRole('button', { name: 'Cor' }).getAttribute('aria-pressed')).toBe(
      'false',
    )
  })

  it('switching to Cor sends the last color, or {h:30, s:100} when there is none', async () => {
    const { user, onCommand } = setup()
    await user.click(screen.getByRole('button', { name: 'Cor' }))
    expect(onCommand).toHaveBeenLastCalledWith({ color: { h: 30, s: 100 } })
    cleanup()
    const again = setup({ color: { h: 200, s: 40 } })
    await again.user.click(screen.getByRole('button', { name: 'Cor' }))
    expect(again.onCommand).toHaveBeenLastCalledWith({ color: { h: 200, s: 40 } })
  })

  it('switching to Branco sends the stored color_temp', async () => {
    const { user, onCommand } = setup({ mode: 'color', color: { h: 1, s: 2 }, color_temp: 25 })
    await user.click(screen.getByRole('button', { name: 'Branco' }))
    expect(onCommand).toHaveBeenLastCalledWith({ color_temp: 25 })
  })

  it('pressing the current mode sends nothing', async () => {
    const { user, onCommand } = setup()
    await user.click(screen.getByRole('button', { name: 'Branco' }))
    expect(onCommand).not.toHaveBeenCalled()
  })

  it('is hidden for lamps without color, which show only White', () => {
    setup({ supports_color: false, mode: 'color', color: { h: 1, s: 2 } })
    expect(screen.queryByRole('group', { name: 'Modo' })).toBeNull()
    expect(wheel()).toBeNull()
    expect(temperature()).toBeTruthy()
  })
})

describe('color mode', () => {
  it('shows the wheel instead of the temperature', () => {
    setup({ mode: 'color', color: { h: 200, s: 100 } })
    expect(wheel()).toBeTruthy()
    expect(temperature()).toBeNull()
    expect(screen.getByText('Matiz 200° · Saturação 100%')).toBeTruthy()
  })

  it('clamps the brightness fill lightness, the wheel keeps the real color', () => {
    const { container } = setup({ mode: 'color', color: { h: 200, s: 100 } })
    const fill = container.querySelector<HTMLElement>('[data-part="fill"]')!
    expect(fill.style.getPropertyValue('--tone')).toBe('hsl(200 100% 60%)')
    const preview = container.querySelector<HTMLElement>('[data-part="preview"]')!
    expect(preview.style.getPropertyValue('--tone')).toBe('hsl(200 100% 50%)')
  })

  it('sends the picked color as integers', async () => {
    const { user, onCommand } = setup({ mode: 'color', color: { h: 200, s: 100 } })
    wheel()!.focus()
    await user.keyboard('{ArrowRight}')
    expect(onCommand).toHaveBeenLastCalledWith({ color: { h: 205, s: 100 } })
  })
})

describe('off lamp', () => {
  const notice = 'Você pode fazer ajustes agora. Eles são aplicados quando a lâmpada acender.'

  it('keeps the sliders editable (dimmed) and shows the notice', async () => {
    const { user, onCommand, container } = setup({ power: false })
    expect(screen.getByText(notice)).toBeTruthy()
    expect(brightness().getAttribute('aria-disabled')).toBeNull()
    const fill = container.querySelector<HTMLElement>('[data-part="fill"]')!
    expect(fill.style.opacity).toBe('0.3')
    brightness().focus()
    await user.keyboard('{ArrowLeft}')
    expect(onCommand).toHaveBeenLastCalledWith({ brightness: 50 })
    temperature()!.focus()
    await user.keyboard('{ArrowRight}')
    expect(onCommand).toHaveBeenLastCalledWith({ color_temp: 75 })
  })

  it('dims the temperature thumb, dots and end labels', () => {
    const { container } = setup({ power: false })
    const section = screen.getByRole('region', { name: 'Temperatura' })
    const tone = section.querySelector<HTMLElement>('[data-part="thumb"] > span')!
    expect(tone.style.getPropertyValue('--tone')).toBe('var(--color-muted)')
    const dots = [...section.querySelectorAll<HTMLElement>('[data-part="dot"]')]
    expect(dots.every((d) => d.className.includes('bg-muted') && d.style.opacity === '0.5')).toBe(
      true,
    )
    expect(section.querySelector('[data-part="labels"]')!.className).toContain('opacity-50')
    expect(container).toBeTruthy()
  })

  it('keeps the same copy in color mode too', () => {
    setup({ power: false, mode: 'color', color: { h: 1, s: 2 } })
    expect(screen.getByText(notice)).toBeTruthy()
  })

  it('has no notice when on', () => {
    setup()
    expect(screen.queryByText(notice)).toBeNull()
  })
})

describe('offline lamp', () => {
  it('disables every control and explains it', async () => {
    const { user, onCommand } = setup({ online: false })
    expect(screen.getByText('Lâmpada offline')).toBeTruthy()
    expect(
      screen.getByText('Tentando reconectar. Os controles voltam quando ela responder.'),
    ).toBeTruthy()
    const power = screen.getByRole('button', {
      name: /^(Apagar|Acender) Teto$/,
    }) as HTMLButtonElement
    expect(power.disabled).toBe(true)
    expect(brightness().getAttribute('aria-disabled')).toBe('true')
    expect(temperature()!.getAttribute('aria-disabled')).toBe('true')
    expect((screen.getByRole('button', { name: 'Cor' }) as HTMLButtonElement).disabled).toBe(true)
    brightness().focus()
    await user.keyboard('{ArrowRight}')
    await user.click(screen.getByRole('button', { name: 'Cor' }))
    expect(onCommand).not.toHaveBeenCalled()
  })
})

describe('LampControlSkeleton', () => {
  it('has the real back button and the loading caption', async () => {
    const onBack = vi.fn<() => void>()
    render(<LampControlSkeleton onBack={onBack} />)
    expect(screen.getByText('Lendo a lâmpada…')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Voltar' }))
    expect(onBack).toHaveBeenCalled()
  })
})
