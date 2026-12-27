import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Color } from '@/api/types'
import { ColorWheel } from './ColorWheel'

afterEach(cleanup)

function wheel(color: Color, disabled = false) {
  const onChange = vi.fn<(color: Color) => void>()
  const view = render(<ColorWheel color={color} disabled={disabled} onChange={onChange} />)
  const slider = screen.getByRole('slider', { name: 'Cor' })
  vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
    left: 10,
    top: 20,
    width: 248,
    height: 248,
    right: 258,
    bottom: 268,
    x: 10,
    y: 20,
    toJSON: () => ({}),
  })
  return { ...view, onChange, slider }
}

describe('ColorWheel', () => {
  it('shows the real color in the thumb and the preview', () => {
    const { container, slider } = wheel({ h: 0, s: 100 })
    expect(slider.getAttribute('aria-valuetext')).toBe('Matiz 0° · Saturação 100%')
    expect(screen.getByText('Matiz 0° · Saturação 100%')).toBeTruthy()
    const thumb = container.querySelector<HTMLElement>('[data-part="thumb"]')!
    // Center at (248, 124) for hue 0 at 3 o'clock; the thumb is 36px.
    expect(thumb.style.left).toBe('230px')
    expect(thumb.style.top).toBe('106px')
    expect(thumb.style.getPropertyValue('--tone')).toBe('hsl(0 100% 50%)')
    const dot = container.querySelector<HTMLElement>('[data-part="preview"]')!
    expect(dot.style.getPropertyValue('--tone')).toBe('hsl(0 100% 50%)')
  })

  it('picks the color under the pointer and follows a drag', () => {
    const { slider, onChange } = wheel({ h: 0, s: 0 })
    fireEvent.pointerDown(slider, { clientX: 10 + 124, clientY: 20 + 248, pointerId: 1 })
    expect(onChange).toHaveBeenLastCalledWith({ h: 90, s: 100 })
    fireEvent.pointerMove(slider, { clientX: 10 + 62, clientY: 20 + 124, pointerId: 1 })
    expect(onChange).toHaveBeenLastCalledWith({ h: 180, s: 50 })
    fireEvent.pointerUp(slider, { pointerId: 1 })
    onChange.mockClear()
    fireEvent.pointerMove(slider, { clientX: 10, clientY: 20, pointerId: 1 })
    expect(onChange).not.toHaveBeenCalled()
  })

  it.each([
    ['{ArrowRight}', { h: 30, s: 50 }, { h: 35, s: 50 }],
    ['{ArrowRight}', { h: 357, s: 50 }, { h: 2, s: 50 }],
    ['{ArrowLeft}', { h: 2, s: 50 }, { h: 357, s: 50 }],
    ['{ArrowUp}', { h: 30, s: 50 }, { h: 30, s: 55 }],
    ['{ArrowUp}', { h: 30, s: 98 }, { h: 30, s: 100 }],
    ['{ArrowDown}', { h: 30, s: 3 }, { h: 30, s: 0 }],
  ])('%s from %j gives %j', async (key, from, to) => {
    const { slider, onChange } = wheel(from)
    slider.focus()
    await userEvent.keyboard(key)
    expect(onChange).toHaveBeenCalledWith(to)
  })

  it('does not report a no-op at the saturation ends', async () => {
    const { slider, onChange } = wheel({ h: 30, s: 100 })
    slider.focus()
    await userEvent.keyboard('{ArrowUp}')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('is not interactive when disabled', async () => {
    const { slider, onChange } = wheel({ h: 30, s: 50 }, true)
    expect(slider.getAttribute('aria-disabled')).toBe('true')
    slider.focus()
    await userEvent.keyboard('{ArrowRight}')
    fireEvent.pointerDown(slider, { clientX: 10, clientY: 20, pointerId: 1 })
    expect(onChange).not.toHaveBeenCalled()
  })

  it('dims the wheel while the light is off, still editable', async () => {
    const onChange = vi.fn<(color: Color) => void>()
    render(<ColorWheel color={{ h: 0, s: 100 }} off disabled={false} onChange={onChange} />)
    const slider = screen.getByRole('slider', { name: 'Cor' })
    expect(slider.className).toContain('opacity-40')
    slider.focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(onChange).toHaveBeenCalledWith({ h: 5, s: 100 })
  })

  it('mixed: picking the color already shown is reported, to equalize the lamps', () => {
    const { slider, onChange } = wheel({ h: 0, s: 0 })
    fireEvent.pointerDown(slider, { clientX: 134, clientY: 144, pointerId: 1 })
    expect(onChange).not.toHaveBeenCalled()
    cleanup()
    const mixed = vi.fn<(color: Color) => void>()
    render(<ColorWheel color={{ h: 0, s: 0 }} mixed disabled={false} onChange={mixed} />)
    const other = screen.getByRole('slider', { name: 'Cor' })
    vi.spyOn(other, 'getBoundingClientRect').mockReturnValue(slider.getBoundingClientRect())
    fireEvent.pointerDown(other, { clientX: 134, clientY: 144, pointerId: 1 })
    expect(mixed).toHaveBeenCalledWith({ h: 0, s: 0 })
  })
})
