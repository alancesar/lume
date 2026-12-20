import { describe, expect, it } from 'vitest'
import css from './index.css?raw'

// Paper tokens (file "Smarthouse"); a drift here must be a deliberate design change.
const dark: Record<string, string> = {
  background: '#121517',
  surface: '#1b2023',
  border: '#2a3135',
  foreground: '#e9ece8',
  muted: '#8d9893',
  accent: '#e3a857',
  'accent-text': 'var(--color-accent)',
  'on-accent': '#121517',
  danger: '#ee7b6d',
  'temp-warm': '#ffb46b',
  'temp-25': '#ffcb93',
  'temp-neutral': '#ffe2bf',
  'temp-75': '#e6e8f4',
  'temp-cool': '#cfe3ff',
}
const light: Record<string, string> = {
  background: '#f3f2ee',
  surface: '#fcfbf9',
  border: '#d3d7d1',
  foreground: '#15191b',
  muted: '#5a6460',
  accent: '#b8721f',
  'accent-text': '#8f5512',
  'on-accent': '#15191b',
  danger: '#b4473a',
  'temp-warm': '#f0a055',
  'temp-25': '#f2b97f',
  'temp-neutral': '#ebcda6',
  'temp-75': '#c9d3ec',
  'temp-cool': '#a3c2ee',
}
const aliases = {
  'temp-0': 'var(--color-temp-warm)',
  'temp-50': 'var(--color-temp-neutral)',
  'temp-100': 'var(--color-temp-cool)',
}

function block(selector: string): string {
  const start = css.indexOf(selector)
  expect(start, `${selector} block`).toBeGreaterThanOrEqual(0)
  return css.slice(start, css.indexOf('}', start))
}

function tokens(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [, name, value] of text.matchAll(/--color-([\w-]+):\s*([^;]+);/g)) {
    out[name!] = value!.trim().toLowerCase()
  }
  return out
}

describe('Paper tokens in index.css', () => {
  it('defines the dark theme by default', () => {
    expect(tokens(block('@theme static {'))).toEqual(dark)
  })

  it('overrides every color in the light theme', () => {
    expect(tokens(block(':root.light {'))).toEqual(light)
  })

  it('keeps the temperature step aliases', () => {
    expect(tokens(block('@theme inline {'))).toEqual(aliases)
  })

  it('maps type, spacing and radius tokens', () => {
    for (const decl of [
      '--text-caption: 13px',
      '--text-body: 15px',
      '--text-title: 18px',
      '--text-headline: 30px',
      '--text-display: 64px',
      '--font-weight-regular: 400',
      '--font-weight-medium: 500',
      '--font-weight-semibold: 600',
      '--font-weight-bold: 700',
      '--spacing-1: 4px',
      '--spacing-2: 8px',
      '--spacing-3: 12px',
      '--spacing-5: 20px',
      '--spacing-6: 24px',
      '--radius-sm: 6px',
      '--radius-md: 16px',
      '--radius-lg: 20px',
      '--radius-xl: 28px',
      '--radius-pill: 9999px',
    ]) {
      expect(css).toContain(decl)
    }
    expect(css).toMatch(/--font-sans:\s*'Inter',/)
    expect(css).toMatch(/--font-mono:\s*'JetBrains Mono',/)
  })
})
