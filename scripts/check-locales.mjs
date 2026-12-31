#!/usr/bin/env node
/*
 * Checks the translation files in data/locales (#86): missing, unused and broken keys, lost placeholders, texts much
 * longer than English, whole screens only, the English-only list, and loose text in the moved screens.
 * Usage: node scripts/check-locales.mjs   (exit 1 when there is a problem). The same rules run in test/locales.test.ts.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkLocales, LANGUAGE_CODES } from './locale-rules.mjs'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
/** The screens moved to the locale files so far. Add a screen here when it is moved. */
export const MOVED_FILES = [
  'src/renderer/src/Tabs.tsx',
  'src/renderer/src/Settings.tsx',
  'src/renderer/src/AppUpdateLine.tsx',
  'src/renderer/src/ThemeChoice.tsx',
  'src/renderer/src/help-level/HelpLevelControl.tsx',
  'src/renderer/src/App.tsx#sidebar'
]

/** The sidebar of App.tsx is moved; the rest of that file (the card pages) is not yet. */
export function movedText(root, entry) {
  const [file, part] = entry.split('#')
  const text = readFileSync(join(root, file), 'utf8')
  if (part !== 'sidebar') return text
  const start = text.indexOf('<aside className="side">')
  const end = text.indexOf('</aside>', start)
  if (start < 0 || end < 0) return ''
  return text.slice(start, end)
}

export function readSources(dir = join(ROOT, 'src')) {
  let out = ''
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out += readSources(path)
    else if (/\.(ts|tsx)$/.test(entry.name)) out += readFileSync(path, 'utf8') + '\n'
  }
  return out
}

export function runCheck(root = ROOT) {
  const texts = {}
  for (const code of LANGUAGE_CODES) {
    try {
      texts[code] = readFileSync(join(root, 'data', 'locales', `${code}.json`), 'utf8')
    } catch {
      texts[code] = undefined
    }
  }
  const movedFiles = {}
  for (const entry of MOVED_FILES) movedFiles[entry] = movedText(root, entry)
  return checkLocales({
    texts,
    englishOnlyText: readFileSync(join(root, 'data', 'locales', 'english-only.json'), 'utf8'),
    sourceText: readSources(join(root, 'src')),
    movedFiles
  })
}

// Run directly: print the problems.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { problems } = runCheck()
  if (problems.length === 0) console.log('Locale files: no problems.')
  else {
    for (const p of problems) console.log(p)
    console.log(`\n${problems.length} problem(s).`)
    process.exitCode = 1
  }
}
