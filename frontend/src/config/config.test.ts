import { describe, expect, it } from 'vitest'
import {
  MAX_BODY_BYTES,
  NEW_CONFIG_TEMPLATE,
  bodyTooLarge,
  issueLabel,
  lineCount,
  offsetOf,
  problemsHeading,
  slugFromDevice,
  snippetFor,
  unassignedCount,
} from './config'

describe('offsetOf', () => {
  const text = 'rooms:\n  - id: casa\n    name: Casa\n'

  it('maps a 1-based line and column to a text offset', () => {
    expect(offsetOf(text, 1, 1)).toBe(0)
    expect(offsetOf(text, 2, 5)).toBe(11)
    expect(text.slice(offsetOf(text, 2, 5))).toMatch(/^id: casa/)
    expect(text.slice(offsetOf(text, 3, 11))).toMatch(/^Casa/)
  })

  it('clamps a line or column past the text', () => {
    expect(offsetOf(text, 99, 1)).toBe(text.length)
    expect(offsetOf(text, 2, 99)).toBe(text.indexOf('\n', 7))
    expect(offsetOf(text, 0, 0)).toBe(0)
    expect(offsetOf('', 3, 4)).toBe(0)
  })

  it('counts columns in code points, so a non-BMP character never breaks the offset', () => {
    const emoji = 'name: 💡 x: y\nnext'
    // Column 9 is the "x" after "name: 💡 " (the emoji is one column, two UTF-16 units).
    expect(emoji.slice(offsetOf(emoji, 1, 9))).toMatch(/^x: y/)
    expect(offsetOf(emoji, 1, 99)).toBe(emoji.indexOf('\n'))
    expect(() => offsetOf('💡💡', 1, 2)).not.toThrow()
    expect(offsetOf('💡💡', 1, 2)).toBe(2)
  })
})

describe('lineCount', () => {
  it('counts a trailing newline as a new (empty) line', () => {
    expect(lineCount('')).toBe(1)
    expect(lineCount('a')).toBe(1)
    expect(lineCount('a\n')).toBe(2)
    expect(lineCount('a\nb\nc')).toBe(3)
  })
})

describe('snippet', () => {
  it('slugs the last 6 characters of the device id', () => {
    expect(slugFromDevice('bf12ab34cd56ef7890ab')).toBe('ef7890ab'.slice(-6))
    expect(slugFromDevice('ABC_DEF.GH')).toBe('def-gh')
    expect(slugFromDevice('__..__')).toBe('lampada')
    expect(slugFromDevice('x')).toBe('x')
  })

  it('is ready to paste under lamps: of a room', () => {
    expect(snippetFor('bf12ab34cd56ef7890ab')).toBe(
      '      - id: 7890ab\n        name: Lâmpada nova\n        device: bf12ab34cd56ef7890ab\n',
    )
  })
})

describe('copy', () => {
  it('counts problems', () => {
    expect(problemsHeading(1)).toBe('1 problema. Nada foi sincronizado.')
    expect(problemsHeading(2)).toBe('2 problemas. Nada foi sincronizado.')
  })

  it('counts unassigned lamps', () => {
    expect(unassignedCount(0)).toBe('Nenhuma')
    expect(unassignedCount(1)).toBe('1 lâmpada')
    expect(unassignedCount(3)).toBe('3 lâmpadas')
  })

  it('labels an issue by position, else by path', () => {
    expect(issueLabel({ path: [], message: 'm', line: 4, column: 7 })).toBe('Linha 4, coluna 7')
    expect(issueLabel({ path: ['rooms', 1, 'name'], message: 'm', line: null, column: null })).toBe(
      'Em rooms › 1 › name',
    )
    expect(issueLabel({ path: [], message: 'm', line: null, column: null })).toBeNull()
  })
})

describe('size pre-check', () => {
  it('measures the JSON body in UTF-8 bytes against the 64 KiB cap', () => {
    expect(MAX_BODY_BYTES).toBe(65536)
    const body = (text: string) => new TextEncoder().encode(JSON.stringify({ text })).length
    const fits = 'a'.repeat(MAX_BODY_BYTES - body(''))
    expect(bodyTooLarge(fits)).toBe(false)
    expect(bodyTooLarge(fits + 'a')).toBe(true)
    // Multi-byte characters count as their UTF-8 size.
    expect(bodyTooLarge('ã'.repeat(MAX_BODY_BYTES / 2))).toBe(true)
  })
})

it('the new-config template is one empty room', () => {
  expect(NEW_CONFIG_TEMPLATE).toBe('rooms:\n  - id: casa\n    name: Casa\n    lamps: []\n')
})
