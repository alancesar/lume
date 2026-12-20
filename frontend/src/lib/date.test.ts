import { describe, expect, it } from 'vitest'
import { formatHeaderDate } from './date'

describe('formatHeaderDate', () => {
  it('writes the weekday, day and month in pt-BR, weekday capitalized', () => {
    expect(formatHeaderDate(new Date(2026, 11, 19, 10))).toBe('Sábado, 19 de dezembro')
  })

  it('capitalizes other weekdays too', () => {
    expect(formatHeaderDate(new Date(2026, 0, 5, 10))).toBe('Segunda-feira, 5 de janeiro')
  })
})
