import { afterEach, describe, expect, it } from 'vitest'
import { applyTheme, getStoredTheme, setTheme, THEME_STORAGE_KEY } from './theme'

afterEach(() => {
  localStorage.clear()
  document.documentElement.classList.remove('light')
})

describe('theme', () => {
  it('is dark by default', () => {
    expect(getStoredTheme()).toBe('dark')
    applyTheme(getStoredTheme())
    expect(document.documentElement.classList.contains('light')).toBe(false)
  })

  it('setTheme("light") adds the class and remembers it', () => {
    setTheme('light')
    expect(document.documentElement.classList.contains('light')).toBe(true)
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light')
    expect(getStoredTheme()).toBe('light')
  })

  it('setTheme("dark") removes the class', () => {
    setTheme('light')
    setTheme('dark')
    expect(document.documentElement.classList.contains('light')).toBe(false)
    expect(getStoredTheme()).toBe('dark')
  })

  it('an unknown stored value falls back to dark', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'neon')
    expect(getStoredTheme()).toBe('dark')
  })
})
