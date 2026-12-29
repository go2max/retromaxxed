import { app, ipcMain, nativeTheme } from 'electron'
import { readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DEFAULT_THEME, readThemeChoice, THEME_FILE, type ThemeChoice } from '../core/theme'
import { findLook } from '../core/looks'

// Matches the page background in styles.css, so the window never flashes a different colour before the page loads.
const LIGHT_BACKGROUND = '#ffffff'
const DARK_BACKGROUND = '#17181a'

let current: ThemeChoice = DEFAULT_THEME

function themePath(): string {
  return join(app.getPath('userData'), THEME_FILE)
}

/** Reads the saved choice and sets it before any window is made. A missing or damaged file means System. */
export function applySavedTheme(): void {
  let saved: unknown = null
  try {
    saved = (JSON.parse(readFileSync(themePath(), 'utf8')) as { theme?: unknown }).theme
  } catch {
    saved = null
  }
  current = readThemeChoice(saved)
  nativeTheme.themeSource = nativeBase(current)
}

/** The native base for a choice: a look follows its own light or dark base, so menus and scroll bars fit it. */
function nativeBase(choice: ThemeChoice): 'system' | 'light' | 'dark' {
  const look = findLook(choice)
  return look ? look.base : (choice as 'system' | 'light' | 'dark')
}

/** The page colour for a window made now, in the theme that is in force. */
export function windowBackground(): string {
  const look = findLook(current)
  if (look) return look.colours.bg
  return nativeTheme.shouldUseDarkColors ? DARK_BACKGROUND : LIGHT_BACKGROUND
}

export function registerThemeHandlers(): void {
  ipcMain.handle('theme:get', (): ThemeChoice => current)
  // Read by the preload before the page is drawn, so the first paint already has the saved look (#371).
  ipcMain.on('theme:initial', (event) => {
    event.returnValue = current
  })

  ipcMain.handle('theme:set', async (_event, value: unknown): Promise<ThemeChoice> => {
    const next = readThemeChoice(value)
    if (next !== value) throw new Error('Unknown theme choice')
    // Save first, so the choice is only switched when it will survive a restart.
    const path = themePath()
    await mkdir(dirname(path), { recursive: true })
    const temp = `${path}.${process.pid}.tmp`
    await writeFile(temp, JSON.stringify({ theme: next }, null, 2), 'utf8')
    await rename(temp, path)
    current = next
    nativeTheme.themeSource = nativeBase(next)
    return next
  })
}
