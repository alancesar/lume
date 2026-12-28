import { describe, expect, it } from 'vitest'
import css from '../index.css?raw'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from './buttons'
import { cn } from './utils'

const SIZES = [...css.matchAll(/--text-(\w+(?:-\w+)*):/g)].map((match) => match[1])

describe('cn', () => {
  it('reads the text sizes from the theme', () => {
    expect(SIZES).toContain('body')
  })

  it.each(SIZES)('keeps text-%s next to a text color, in either order', (size) => {
    expect(cn(`text-${size} text-foreground`)).toBe(`text-${size} text-foreground`)
    expect(cn(`text-foreground text-${size}`)).toBe(`text-foreground text-${size}`)
  })

  it('still lets the later size and the later color win', () => {
    expect(cn('text-body text-muted', 'text-caption text-danger')).toBe('text-caption text-danger')
    expect(cn('text-body', 'text-[14px]')).toBe('text-[14px]')
  })
})

describe('full-width buttons', () => {
  it.each([
    ['PRIMARY_BUTTON', PRIMARY_BUTTON, 'text-on-accent'],
    ['SECONDARY_BUTTON', SECONDARY_BUTTON, 'text-foreground'],
  ])('%s keeps its size, line height and color', (_name, button, color) => {
    expect(button.split(' ')).toEqual(
      expect.arrayContaining(['text-body', 'leading-[18px]', color]),
    )
  })
})
