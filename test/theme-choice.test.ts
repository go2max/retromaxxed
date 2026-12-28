import { describe, expect, it } from 'vitest'
import { DEFAULT_THEME, readThemeChoice, THEME_CHOICES } from '../src/core/theme'

describe('readThemeChoice', () => {
  it('keeps the three choices the settings offer', () => {
    expect(THEME_CHOICES).toEqual(['system', 'light', 'dark'])
    for (const choice of THEME_CHOICES) expect(readThemeChoice(choice)).toBe(choice)
  })

  it('uses System when nothing usable is saved', () => {
    expect(DEFAULT_THEME).toBe('system')
    for (const bad of [undefined, null, '', 'DARK', 'dark ', 1, true, { theme: 'dark' }, ['dark'], 'toString', '__proto__']) {
      expect(readThemeChoice(bad)).toBe('system')
    }
  })
})
