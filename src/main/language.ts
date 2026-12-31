import { app, ipcMain } from 'electron'
import { readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DEFAULT_LANGUAGE, LANGUAGE_FILE, readLanguageChoice, suggestLanguage, type LanguageId } from '../core/i18n'
import { SHIPPED_LOCALES, setActiveLanguage } from '../core/locales'

/** What the window needs before it draws: the saved choice, the suggestion, and the words of every language. */
export type LanguageInitial = {
  language: LanguageId | null
  suggestion: LanguageId | null
  bundles: Record<string, Record<string, string>>
}

let chosen: LanguageId | null = null
let suggestion: LanguageId | null = null

function languagePath(): string {
  return join(app.getPath('userData'), LANGUAGE_FILE)
}

/** Reads the saved choice. A missing or damaged file means the person has not chosen: English stays. */
export function applySavedLanguage(): void {
  let saved: unknown = null
  try {
    saved = (JSON.parse(readFileSync(languagePath(), 'utf8')) as { language?: unknown }).language
  } catch {
    saved = null
  }
  chosen = readLanguageChoice(saved)
  suggestion = suggestLanguage(app.getLocale())
  setActiveLanguage(chosen ?? DEFAULT_LANGUAGE, SHIPPED_LOCALES.bundles)
}

export function registerLanguageHandlers(): void {
  // Read by the preload before the page is drawn, so the first words are the chosen ones.
  ipcMain.on('language:initial', (event) => {
    const value: LanguageInitial = { language: chosen, suggestion, bundles: SHIPPED_LOCALES.bundles }
    event.returnValue = value
  })

  ipcMain.handle('language:set', async (_event, value: unknown): Promise<LanguageId> => {
    const next = readLanguageChoice(value)
    if (next === null) throw new Error('Unknown language')
    // Save first, so the choice is only switched when it will survive a restart.
    const path = languagePath()
    await mkdir(dirname(path), { recursive: true })
    const temp = `${path}.${process.pid}.tmp`
    await writeFile(temp, JSON.stringify({ language: next }, null, 2), 'utf8')
    await rename(temp, path)
    chosen = next
    setActiveLanguage(next, SHIPPED_LOCALES.bundles)
    return next
  })
}
