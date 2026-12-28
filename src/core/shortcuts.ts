/**
 * Keyboard shortcuts for the app window. Pure functions only, so they can be tested without a window.
 *
 * Rules: the main key is Cmd on macOS and Ctrl everywhere else. Alt and Shift are never used, so the shortcuts
 * don't clash with screen readers or system keys. Nothing here is destructive.
 */

/** Each shortcut jumps to one section. `id` is matched by the window; `key` is the number key. */
export const SECTION_SHORTCUTS = [
  { id: 'overview', key: '1', label: 'Overview' },
  { id: 'games', key: '2', label: 'Games' },
  { id: 'backup', key: '3', label: 'Backup' },
  { id: 'tools', key: '4', label: 'Tools' }
] as const

export type SectionShortcutId = (typeof SECTION_SHORTCUTS)[number]['id']

/** The key that goes with the number, as people read it on this system. */
export function mainKeyName(isMac: boolean): 'Cmd' | 'Ctrl' {
  return isMac ? 'Cmd' : 'Ctrl'
}

export interface KeyInput {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
}

/** The section a key press asks for, or null when it is not one of our shortcuts. */
export function matchSectionShortcut(input: KeyInput, isMac: boolean): SectionShortcutId | null {
  if (input.altKey || input.shiftKey) return null
  const mainDown = isMac ? input.metaKey && !input.ctrlKey : input.ctrlKey && !input.metaKey
  if (!mainDown) return null
  const hit = SECTION_SHORTCUTS.find((shortcut) => shortcut.key === input.key)
  return hit ? hit.id : null
}

/** The list shown to the person, with the right main key for this system. Search is a shortcut too. */
export function shortcutLines(isMac: boolean): string[] {
  const main = mainKeyName(isMac)
  return [
    ...SECTION_SHORTCUTS.map((shortcut) => `${main}+${shortcut.key}: go to ${shortcut.label}`),
    `${main}+F: search games (on the Games tab)`,
    'Tab and Shift+Tab: move between controls',
    'Arrow keys: move between the tabs',
    'Escape: leave a tool, or cancel a confirmation'
  ]
}
