// Dark is the default theme (PRD 01 section 2); light is opt-in via the
// `light` class on <html>, which swaps the Paper tokens in index.css.

export type Theme = 'dark' | 'light'

export const THEME_STORAGE_KEY = 'smarthouse.theme'

function storage(): Storage | null {
  try {
    return window.localStorage
  } catch {
    return null // e.g. storage disabled by the browser
  }
}

export function getStoredTheme(): Theme {
  return storage()?.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark'
}

export function applyTheme(theme: Theme): void {
  document.documentElement.classList.toggle('light', theme === 'light')
}

export function setTheme(theme: Theme): void {
  applyTheme(theme)
  storage()?.setItem(THEME_STORAGE_KEY, theme)
}
