/**
 * The pages of the app that the Help entries can point to (their `where`). Tool ids are not listed here: each tool
 * is a folder under src/renderer/src/tools with its own id, and a test reads them from there.
 * Electron-free so the tests and the web guide can use it.
 */
export const HELP_TAB_PAGES = [
  'overview',
  'games',
  'saves',
  'handheld',
  'play',
  'backup',
  'history',
  'logs',
  'tools',
  'files'
] as const

/** Pages outside the card's tabs. They can be linked to, but "Open this page" only opens the tabs and tools. */
export const HELP_OTHER_PAGES = ['welcome', 'move', 'format', 'cards'] as const

export function isHelpTab(id: string): boolean {
  return (HELP_TAB_PAGES as readonly string[]).includes(id)
}
