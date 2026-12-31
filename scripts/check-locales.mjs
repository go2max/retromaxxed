#!/usr/bin/env node
/*
 * Checks the translation files in data/locales (#86): missing, unused and broken keys, lost placeholders, texts much
 * longer than English, whole screens only, the English-only list, and loose text in the moved screens.
 * Usage: node scripts/check-locales.mjs   (exit 1 when there is a problem). The same rules run in test/locales.test.ts.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkLocales, LANGUAGE_CODES, pageReport } from './locale-rules.mjs'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
/** The pages and their moved files come from data/locales/pages.json: the one list. */
export const PAGES = JSON.parse(readFileSync(join(ROOT, 'data', 'locales', 'pages.json'), 'utf8'))
/** Every file that holds moved words (from the pages list). */
export const MOVED_FILES = [...new Set(PAGES.flatMap((p) => p.files))]

/** The sidebar of App.tsx is moved (#sidebar); files with pieces that moved are marked (#moved); the rest is not yet. */
export function movedText(root, entry) {
  const [file, part] = entry.split('#')
  const text = readFileSync(join(root, file), 'utf8')
  if (part === 'moved') {
    // Pieces between "/* moved:start */" and "/* moved:end */" in the source: the parts that moved.
    const pieces = []
    for (let at = 0; ; ) {
      const a = text.indexOf('/* moved:start */', at)
      if (a < 0) break
      const b = text.indexOf('/* moved:end */', a)
      if (b < 0) break
      pieces.push(text.slice(a, b))
      at = b
    }
    return pieces.join('\n')
  }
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
    sourceText: readSources(join(root, 'src')) + readFileSync(join(root, 'data', 'locales', 'pages.json'), 'utf8'),
    movedFiles
  })
}

export const DOC_START = '<!-- pages:start -->'
export const DOC_END = '<!-- pages:end -->'

/** Puts the table into docs/maintainers/languages.md between its two markers. */
export function writeDoc(table, root = ROOT) {
  const path = join(root, 'docs', 'maintainers', 'languages.md')
  const doc = readFileSync(path, 'utf8')
  const a = doc.indexOf(DOC_START)
  const b = doc.indexOf(DOC_END)
  if (a < 0 || b < a) throw new Error('languages.md has no pages markers')
  writeFileSync(path, doc.slice(0, a + DOC_START.length) + '\n' + table.join('\n') + '\n' + doc.slice(b), 'utf8')
}

// Run directly: print the table and the problems.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { problems } = runCheck()
  const texts = Object.fromEntries(LANGUAGE_CODES.map((c) => [c, readFileSync(join(ROOT, 'data', 'locales', `${c}.json`), 'utf8')]))
  const table = pageReport(PAGES, texts)
  console.log(table.join('\n'))
  if (process.argv.includes('--write-doc')) writeDoc(table)
  if (problems.length === 0) console.log('\nLocale files: no problems.')
  else {
    for (const p of problems) console.log(p)
    console.log(`\n${problems.length} problem(s).`)
    process.exitCode = 1
  }
}
