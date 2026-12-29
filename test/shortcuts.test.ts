import { describe, expect, it } from 'vitest'
import { matchSectionShortcut, shortcutLines, type KeyInput } from '../src/core/shortcuts'

const press = (over: Partial<KeyInput>): KeyInput => ({ key: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...over })

describe('section shortcuts', () => {
  it('uses Ctrl on Windows and Linux', () => {
    expect(matchSectionShortcut(press({ key: '2', ctrlKey: true }), false)).toBe('games')
    expect(matchSectionShortcut(press({ key: '4', ctrlKey: true }), false)).toBe('tools')
  })

  it('uses Cmd on macOS and ignores Ctrl there', () => {
    expect(matchSectionShortcut(press({ key: '3', metaKey: true }), true)).toBe('backup')
    expect(matchSectionShortcut(press({ key: '3', ctrlKey: true }), true)).toBeNull()
  })

  it('ignores Ctrl on macOS and Cmd on Windows and Linux', () => {
    expect(matchSectionShortcut(press({ key: '1', metaKey: true }), false)).toBeNull()
    expect(matchSectionShortcut(press({ key: '1', ctrlKey: true, metaKey: true }), false)).toBeNull()
  })

  it('never uses Alt or Shift, so system and screen reader keys are left alone', () => {
    expect(matchSectionShortcut(press({ key: '1', ctrlKey: true, altKey: true }), false)).toBeNull()
    expect(matchSectionShortcut(press({ key: '1', ctrlKey: true, shiftKey: true }), false)).toBeNull()
    expect(matchSectionShortcut(press({ key: '1', metaKey: true, shiftKey: true }), true)).toBeNull()
  })

  it('needs the main key and a listed number', () => {
    expect(matchSectionShortcut(press({ key: '1' }), false)).toBeNull()
    expect(matchSectionShortcut(press({ key: '9', ctrlKey: true }), false)).toBeNull()
    expect(matchSectionShortcut(press({ key: 'f', ctrlKey: true }), false)).toBeNull()
  })
})

describe('shortcut list', () => {
  it('shows the key that matches the system', () => {
    const mac = shortcutLines(true)
    const other = shortcutLines(false)
    expect(mac).toContain('Cmd+1: go to Overview')
    expect(mac.join('\n')).not.toMatch(/Ctrl\+/)
    expect(other).toContain('Ctrl+1: go to Overview')
    expect(other.join('\n')).not.toMatch(/Cmd\+/)
  })

  it('lists every section shortcut the window actually handles', () => {
    const lines = shortcutLines(false).join('\n')
    for (const [key, label] of [['1', 'Overview'], ['2', 'Games'], ['3', 'Backup'], ['4', 'Tools']]) {
      expect(lines).toContain(`Ctrl+${key}: go to ${label}`)
      expect(matchSectionShortcut(press({ key, ctrlKey: true }), false)).not.toBeNull()
    }
  })
})
