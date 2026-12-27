import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrightnessSlider, TemperatureSlider } from './sliders'

afterEach(cleanup)

function rect(el: Element, width = 344) {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width,
    height: 44,
    right: width,
    bottom: 44,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  })
}

function brightness(value: number, props: Partial<Parameters<typeof BrightnessSlider>[0]> = {}) {
  const onChange = vi.fn<(value: number) => void>()
  render(
    <BrightnessSlider
      value={value}
      tone="var(--color-temp-50)"
      off={false}
      disabled={false}
      onChange={onChange}
      {...props}
    />,
  )
  return { onChange, slider: screen.getByRole('slider', { name: 'Brilho' }) }
}

describe('BrightnessSlider', () => {
  it('exposes the step name as aria-valuetext', () => {
    const { slider } = brightness(75)
    expect(slider.getAttribute('aria-valuetext')).toBe('Leitura')
    expect(slider.getAttribute('aria-valuenow')).toBe('75')
    expect(slider.tabIndex).toBe(0)
  })

  it.each([
    ['{ArrowRight}', 50, 75],
    ['{ArrowUp}', 50, 75],
    ['{ArrowLeft}', 50, 25],
    ['{ArrowDown}', 25, 1],
    ['{Home}', 75, 1],
    ['{End}', 1, 100],
  ])('%s from %i moves to %i', async (key, from, to) => {
    const { slider, onChange } = brightness(from)
    slider.focus()
    await userEvent.keyboard(key)
    expect(onChange).toHaveBeenCalledWith(to)
  })

  it('does nothing past the ends', async () => {
    const { slider, onChange } = brightness(100)
    slider.focus()
    await userEvent.keyboard('{ArrowRight}{End}')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('snaps a tap and a drag to the nearest step', () => {
    const { slider, onChange } = brightness(50)
    rect(slider)
    // Track usable width: 344 - 44 = 300, starting 22px in.
    fireEvent.pointerDown(slider, { clientX: 22 + 300 * 0.7, pointerId: 1 })
    expect(onChange).toHaveBeenLastCalledWith(75)
    fireEvent.pointerMove(slider, { clientX: 0, pointerId: 1 })
    expect(onChange).toHaveBeenLastCalledWith(1)
    fireEvent.pointerUp(slider, { pointerId: 1 })
    onChange.mockClear()
    fireEvent.pointerMove(slider, { clientX: 344, pointerId: 1 })
    expect(onChange).not.toHaveBeenCalled()
  })

  it('does not report the step it is already on', () => {
    const { slider, onChange } = brightness(50)
    rect(slider)
    fireEvent.pointerDown(slider, { clientX: 172, pointerId: 1 })
    expect(onChange).not.toHaveBeenCalled()
  })

  describe('touch', () => {
    // The Home is a list of sliders: scrolling over one must not change a lamp.
    const at = (ratio: number) => 22 + 300 * ratio
    const touch = (clientX: number) => ({ clientX, pointerId: 1, pointerType: 'touch' })

    it('a touch that becomes a scroll changes nothing', () => {
      const { slider, onChange } = brightness(50)
      rect(slider)
      expect(slider.className).toMatch(/touch-pan-y/)
      fireEvent.pointerDown(slider, touch(at(1)))
      fireEvent.pointerMove(slider, touch(at(1) - 3))
      fireEvent.pointerCancel(slider, touch(at(1) - 3))
      expect(onChange).not.toHaveBeenCalled()
    })

    it('a scroll that drifts sideways changes nothing either', () => {
      const { slider, onChange } = brightness(50)
      rect(slider)
      fireEvent.pointerDown(slider, { ...touch(at(1)), clientY: 60 })
      fireEvent.pointerMove(slider, { ...touch(at(1) - 9), clientY: 40 })
      fireEvent.pointerCancel(slider, touch(at(1) - 9))
      expect(onChange).not.toHaveBeenCalled()
    })

    it('a tap snaps when the finger lifts', () => {
      const { slider, onChange } = brightness(50)
      rect(slider)
      fireEvent.pointerDown(slider, touch(at(1)))
      expect(onChange).not.toHaveBeenCalled()
      fireEvent.pointerUp(slider, touch(at(1)))
      expect(onChange.mock.calls).toEqual([[100]])
    })

    it('a sideways drag follows the finger', () => {
      const { slider, onChange } = brightness(50)
      rect(slider)
      fireEvent.pointerDown(slider, touch(at(0.5)))
      fireEvent.pointerMove(slider, touch(at(0.75)))
      expect(onChange).toHaveBeenLastCalledWith(75)
    })
  })

  describe('mixed values', () => {
    it('a tap on the current step reports it, once, so every lamp gets it', () => {
      const { slider, onChange } = brightness(50, { mixed: true })
      rect(slider)
      fireEvent.pointerDown(slider, { clientX: 172, pointerId: 1 })
      expect(onChange).not.toHaveBeenCalled()
      fireEvent.pointerUp(slider, { clientX: 172, pointerId: 1 })
      expect(onChange.mock.calls).toEqual([[50]])
    })

    it('a drag to another step does not report twice', () => {
      const { slider, onChange } = brightness(50, { mixed: true })
      rect(slider)
      fireEvent.pointerDown(slider, { clientX: 172, pointerId: 1 })
      fireEvent.pointerMove(slider, { clientX: 344, pointerId: 1 })
      fireEvent.pointerUp(slider, { clientX: 344, pointerId: 1 })
      expect(onChange.mock.calls).toEqual([[100]])
    })

    it('a key past the end reports the end', async () => {
      const { slider, onChange } = brightness(100, { mixed: true })
      slider.focus()
      await userEvent.keyboard('{ArrowRight}')
      expect(onChange.mock.calls).toEqual([[100]])
    })
  })

  it('fills with the tone at the step opacity; off is muted at 0.3', () => {
    const { container } = render(
      <BrightnessSlider
        value={25}
        tone="hsl(1 2% 60%)"
        off={false}
        disabled={false}
        onChange={() => {}}
      />,
    )
    const fill = container.querySelector<HTMLElement>('[data-part="fill"]')!
    expect(fill.style.opacity).toBe('0.62')
    expect(fill.style.getPropertyValue('--tone')).toBe('hsl(1 2% 60%)')
    cleanup()
    const off = render(
      <BrightnessSlider value={25} tone="hsl(1 2% 60%)" off disabled={false} onChange={() => {}} />,
    )
    const offFill = off.container.querySelector<HTMLElement>('[data-part="fill"]')!
    expect(offFill.style.opacity).toBe('0.3')
    expect(offFill.style.getPropertyValue('--tone')).toBe('var(--color-muted)')
  })

  it('stays editable when the lamp is off', async () => {
    const { slider, onChange } = brightness(50, { off: true })
    expect(slider.getAttribute('aria-disabled')).toBeNull()
    slider.focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(onChange).toHaveBeenCalledWith(75)
  })

  it('is not interactive when disabled (offline)', async () => {
    const { slider, onChange } = brightness(50, { disabled: true })
    rect(slider)
    expect(slider.getAttribute('aria-disabled')).toBe('true')
    expect(slider.tabIndex).toBe(-1)
    slider.focus()
    await userEvent.keyboard('{ArrowRight}')
    fireEvent.pointerDown(slider, { clientX: 344, pointerId: 1 })
    expect(onChange).not.toHaveBeenCalled()
  })

  it('hides the dot of the current step', () => {
    const { container } = render(
      <BrightnessSlider value={50} tone="red" off={false} disabled={false} onChange={() => {}} />,
    )
    const dots = [...container.querySelectorAll<HTMLElement>('[data-part="dot"]')]
    expect(dots).toHaveLength(4)
  })
})

describe('TemperatureSlider', () => {
  it('names the step, moves by step and has no end labels', async () => {
    const onChange = vi.fn<(value: number) => void>()
    render(<TemperatureSlider value={0} off={false} disabled={false} onChange={onChange} />)
    const slider = screen.getByRole('slider', { name: 'Temperatura' })
    expect(slider.getAttribute('aria-valuetext')).toBe('Quente')
    slider.focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(onChange).toHaveBeenCalledWith(25)
    // The label row above it already names the step (Paper: LightSheet).
    expect(screen.queryByText('Quente')).toBeNull()
    expect(screen.queryByText('Fria')).toBeNull()
  })

  it('snaps a tap to the nearest step', () => {
    const onChange = vi.fn<(value: number) => void>()
    render(<TemperatureSlider value={0} off={false} disabled={false} onChange={onChange} />)
    const slider = screen.getByRole('slider', { name: 'Temperatura' })
    rect(slider)
    fireEvent.pointerDown(slider, { clientX: 22 + 300 * 0.55, pointerId: 1 })
    expect(onChange).toHaveBeenCalledWith(50)
  })
})
