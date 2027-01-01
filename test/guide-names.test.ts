import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { GUIDE_DIR } from '../scripts/build-guide.mjs'

/*
 * Every name written in **bold** on a guide page must be a name the app really uses: a button, a tab, a
 * tool, a group, a choice or a label. The check looks for the name as a whole piece of text in the app's source.
 * Bold that is only for emphasis (a sentence, a name of a system or a file) is either a sentence (it ends in a full
 * stop, comma, colon or question mark) or on the list below, with the reason.
 */

const SRC = resolve(__dirname, '../src')
const ROOT = resolve(__dirname, '..')

/** Words a guide page writes in bold that are not on the app's screens, with the reason each one is allowed. */
const ALLOWED: Record<string, string> = {
  'Ctrl+F': 'a keyboard key',
  'Cmd+F': 'a keyboard key (Mac)',
  Escape: 'a keyboard key',
  B: 'a handheld button',
  Yes: 'an answer on the handheld screen (firmware or the handheld app text)',
  No: 'an answer on the handheld screen or a dialog of the computer',
  Format: 'a computer system dialog, named so people do not click it',
  Ignore: 'a Mac system dialog',
  Cancel: 'a Windows system dialog',
  Windows: 'an operating system name',
  'A Mac': 'an operating system name',
  'RetroMaxxed': 'the app name',
  Options: 'the handheld firmware menu (not in this source)',
  'Clean up Last Played': 'a handheld app screen (in handheld/screens, not src)',
  'What next?': 'a handheld app screen (in handheld/screens, not src)',
  Leaderboard: 'a handheld app screen (in handheld/screens, not src)',
  Badges: 'a handheld app screen (in handheld/screens, not src)',
  Status: 'a handheld app screen (in handheld/screens, not src)',
  'Find a game': 'a handheld app screen and a label (in handheld/ or src)',
  'Test this handheld': 'a handheld app screen (in handheld/screens, not src)',
  'Sleep and battery test': 'a handheld app screen (in handheld/screens, not src)',
  'Facts for the project': 'a handheld app screen and a heading in the desktop app',
  Update: 'a handheld app screen (in handheld/app.sh, not src)',
  Remove: 'a handheld app screen (in handheld/app.sh, not src)',
  Hardware: 'a tab name (in src/renderer/src/Tabs.tsx)',
  Backups: 'a folder name the app creates',
  ROMS2: 'a folder name on the card',
  '/roms': 'a folder on the card',
  '/roms2': 'a folder on the card',
  'psp/ppsspp/PSP/SAVEDATA': 'a folder on the card',
  exFAT: 'a card format name',
  'one partition': 'a card term',
  dArkOS: 'a system name',
  dArkOSRE: 'a system name',
  dArkOSen: 'a system name',
  arkos4clone: 'a system name',
  ark: 'the handheld user name',
  'Move to a new system': 'a tool in the desktop app (in src/renderer/src/move)',
  'Check a new handheld\'s card': 'a tool in the desktop app (in src/renderer/src/tools)',
  'First start checklist': 'a tool in the desktop app (in src/renderer/src/tools)',
  'Black screen helper': 'a tool in the desktop app (in src/renderer/src/tools)',
  'Wi-Fi for the handheld': 'a tool in the desktop app (in src/renderer/src/tools)',
  'Wi-Fi on this handheld': 'a heading in the desktop app',
  'Wi-Fi ready': 'a word the desktop app shows (src/core/wifi-check.ts)',
  'Wi-Fi ready (USB adapter)': 'a word the desktop app shows (src/renderer/src/handheld)',
  'No Wi-Fi': 'a word the desktop app shows (src/renderer/src/handheld)',
  'Not checked yet': 'a word the desktop app shows (src/renderer/src/handheld)',
  "Couldn't read the check": 'a word the desktop app shows (src/renderer/src/handheld)',
  Waiting: 'a word the desktop app shows (src/renderer/src/tools/wifi-file)',
  'Preview setting aside': 'the start of a button label that ends in a count (src/renderer/src/tools/mac-leftovers)',
  'Too big to keep here': 'a word the desktop app shows (src/renderer/src/Saves.tsx)',
  'System Settings': 'a name on macOS, not in this app',
  'Privacy & Security': 'a name on macOS, not in this app',
  'Removable Volumes': 'a switch in macOS System Settings, not in this app',
  'Security': 'a name on macOS, not in this app',
  'Open Anyway': 'a name on macOS, not in this app'
}

/** Bold names that end in a full stop, comma, colon, question mark or exclamation mark are sentences. */
const SENTENCE_END = /[.,:;?!]$/

/** The name, as it appears in a source file: a whole quoted or element text, with optional "..." or "…" after it. */
function appearsInSource(name: string, source: string): boolean {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, "(['’]|&apos;)")
  const rx = new RegExp(`(['"\`>{]|^\\s*)${esc}(…|\\.\\.\\.)?(['"\`<]|\\s*$)`, 'm')
  return rx.test(source)
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) sourceFiles(path, out)
    else if (/\.(ts|tsx)$/.test(name)) out.push(path)
  }
  return out
}

/** The source text the window and the main process use, plus the app's data files, joined once. */
const allSource = [...sourceFiles(SRC), join(ROOT, 'data/handheld-presets.json'), join(ROOT, 'data/handheld-settings.json'), join(ROOT, 'data/locales/en.json')]
  .map((path) => readFileSync(path, 'utf8'))
  .join('\n')

/** The handheld screens and the handheld script are source too, for the names only they hold. */
const handheldSource = [join(ROOT, 'handheld/app.sh'), ...sourceFiles(join(ROOT, 'handheld/screens')).map((p) => p)]
  .filter((p) => existsSync(p))
  .map((p) => readFileSync(p, 'utf8'))
  .join('\n')

function boldNames(source: string): string[] {
  const found: string[] = []
  for (const match of source.matchAll(/\*\*([^*\n]+)\*\*/g)) found.push(match[1]!.trim())
  return found
}

describe('guide: bold names exist in the app', () => {
  const pages = readdirSync(GUIDE_DIR).filter((n) => n.endsWith('.md'))

  it('every bold name on a guide page is on the app\'s screens, or on the allowed list', () => {
    const missing: string[] = []
    for (const page of pages) {
      const text = readFileSync(join(GUIDE_DIR, page), 'utf8')
      for (const name of boldNames(text)) {
        if (SENTENCE_END.test(name)) continue
        const plain = name.replace(/…$/, '').replace(/\.\.\.$/, '').trim()
        if (ALLOWED[name] !== undefined || ALLOWED[plain] !== undefined) continue
        if (appearsInSource(plain, allSource) || appearsInSource(plain, handheldSource)) continue
        missing.push(`${page}: **${name}**`)
      }
    }
    expect(missing).toEqual([])
  })

  it('the allowed list has no entry that the guide no longer uses', () => {
    const used = new Set<string>()
    for (const page of pages) {
      for (const name of boldNames(readFileSync(join(GUIDE_DIR, page), 'utf8'))) used.add(name)
    }
    const unused = Object.keys(ALLOWED).filter((name) => !used.has(name))
    expect(unused).toEqual([])
  })

  it('catches a name that is not in the app (the check itself works)', () => {
    expect(appearsInSource('Put on card…'.replace(/…$/, ''), allSource)).toBe(true)
    expect(appearsInSource('Press the missing button', allSource)).toBe(false)
    expect(appearsInSource('Clear', "const label = 'Clearing'")).toBe(false)
  })
})

describe('guide: the required pages exist', () => {
  it.each([
    'wifi-handheld.md',
    'computer-connect.md',
    'save-copies.md',
    'share-saves.md',
    'shared-library.md',
    'mac-files.md',
    'game-breaks.md',
    'theme-change.md',
    'find-games.md',
    'handheld-app.md'
  ])('%s is in the guide', (name) => {
    expect(existsSync(join(GUIDE_DIR, name))).toBe(true)
  })
})
