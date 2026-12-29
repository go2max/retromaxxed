/*
 * Checks the Help dictionary against the app (issue #361):
 *  - every link points to an entry, and every "where" to a page or tool that exists;
 *  - every page and tool has an entry. The ones missing are printed. They fail the check only when
 *    HELP_REQUIRE_ALL=1 is set, so the texts can land in steps. Run that once all the texts are in.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { readHelpFiles, type HelpEntry } from '../src/core/help'
import { HELP_OTHER_PAGES, HELP_TAB_PAGES } from '../src/core/help-pages'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const DIR = `${ROOT}data/help/`
const TOOLS = `${ROOT}src/renderer/src/tools/`

/** The id each tool declares in its tool.tsx. Read as text, so this works in every test run. */
export function toolIds(): string[] {
  return readdirSync(TOOLS, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => ({ folder: d.name, text: readFileSync(`${TOOLS}${d.name}/tool.tsx`, 'utf8') }))
    .filter((t) => /export const tool\b/.test(t.text))
    .map((t) => {
      const match = /export const tool[^=]*=\s*\{\s*id:\s*'([a-z0-9-]+)'/.exec(t.text)
      if (!match?.[1]) throw new Error(`${t.folder}/tool.tsx: no id found`)
      return match[1]
    })
}

function loadEntries(): HelpEntry[] {
  const files = readdirSync(DIR)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => ({ name, text: readFileSync(`${DIR}${name}`, 'utf8') }))
  const result = readHelpFiles(files)
  if (!result.ok) throw new Error(result.problems.join('\n'))
  return result.entries
}

const entries = loadEntries()
const pages = [...HELP_TAB_PAGES, ...HELP_OTHER_PAGES]
const tools = toolIds()

describe('help coverage', () => {
  it('every link leads to an entry', () => {
    const ids = new Set(entries.map((e) => e.id))
    const broken = entries.flatMap((e) => e.links.filter((l) => !ids.has(l)).map((l) => `${e.id} -> ${l}`))
    expect(broken).toEqual([])
  })

  it('every "where" is a page or tool that exists', () => {
    const known = new Set([...pages, ...tools])
    const broken = entries.filter((e) => e.where !== null && !known.has(e.where)).map((e) => `${e.id} -> ${e.where}`)
    expect(broken).toEqual([])
  })

  it('finds every tool id (the list is not empty)', () => {
    expect(tools.length).toBeGreaterThan(40)
    expect(new Set(tools).size).toBe(tools.length)
  })

  it('prints the pages and tools with no entry, and fails only when all are required', () => {
    const covered = new Set(entries.map((e) => e.where))
    const missing = [...pages.filter((p) => !['welcome', 'move', 'format', 'cards'].includes(p)), ...tools].filter(
      (id) => !covered.has(id)
    )
    console.log(`Help: ${missing.length} of ${pages.length - 4 + tools.length} pages and tools have no entry yet:\n  ${missing.join(', ')}`)
    if (process.env['HELP_REQUIRE_ALL'] === '1') expect(missing).toEqual([])
  })
})
