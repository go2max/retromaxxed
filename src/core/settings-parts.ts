import { t } from './locales'
/**
 * The parts of the Settings page, in order. One list: the page draws them, the sidebar's "Update ready" line and the
 * Help "open this page" links name them. Electron-free, so the tests and the web guide can read it.
 */
export const SETTINGS_PARTS = [
  { id: 'how-much', heading: 'How much it does' },
  { id: 'colours', heading: 'Colours and looks' },
  { id: 'safe-files', heading: 'Safe files' },
  { id: 'updates', heading: 'Updates' },
  { id: 'about', heading: 'About' }
] as const

export type SettingsPartId = (typeof SETTINGS_PARTS)[number]['id']

/** The page id a Help entry or a button uses to open one part of Settings: "settings-how-much" and so on. */
export const SETTINGS_PAGE_IDS: readonly string[] = SETTINGS_PARTS.map((part) => `settings-${part.id}`)

/** True for "settings" (the page, from its top) and for each part. */
export function isSettingsPage(id: string): boolean {
  return id === 'settings' || SETTINGS_PAGE_IDS.includes(id)
}

/** The part a page id opens: null for the top of the page, or for an id that is not a settings page. */
export function settingsPartOf(id: string): SettingsPartId | null {
  const found = SETTINGS_PARTS.find((part) => `settings-${part.id}` === id)
  return found ? found.id : null
}

/**
 * The words of the small line beside "Settings" in the sidebar. An update that is ready, a problem Safe files has to
 * report, and a failed read (which is never shown as "fine"). Empty when there is nothing to say.
 */
export function settingsSignalWords(signal: { updateReady: boolean; updateOut?: string | null; macHint?: string | null; safeFilesLook: boolean; failed: boolean }): string[] {
  const words: string[] = []
  if (signal.updateReady) words.push(t('signal.updateReady'))
  // Where the app can't install it by itself, this is all one hears.
  else if (signal.updateOut) words.push(t('signal.version', { version: signal.updateOut }))
  if (signal.macHint) words.push(signal.macHint)
  if (signal.safeFilesLook) words.push(t('signal.safeFiles'))
  if (signal.failed) words.push(t('signal.failed'))
  return words
}
