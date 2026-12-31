import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { readHelpFiles, type HelpEntry } from '../src/core/help'

// Repo folders are read as text; each path is built with "/" so the test also runs on Windows.
const ROOT = fileURLToPath(new URL('../', import.meta.url))
const HELP_DIR = `${ROOT}data/help/`
const TOOLS_DIR = `${ROOT}src/renderer/src/tools/`

function loadEntries(): HelpEntry[] {
  const files = readdirSync(HELP_DIR)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => ({ name, text: readFileSync(`${HELP_DIR}${name}`, 'utf8') }))
  const result = readHelpFiles(files)
  if (!result.ok) throw new Error(result.problems.join('\n'))
  return result.entries
}

/** Page ids from the TABS list in Tabs.tsx. */
function pageIds(): string[] {
  const src = readFileSync(`${ROOT}src/renderer/src/Tabs.tsx`, 'utf8')
  const block = src.slice(src.indexOf('const TABS'), src.indexOf('];', src.indexOf('const TABS')))
  return [...block.matchAll(/id: '([a-z0-9-]+)'/g)].map((m) => m[1] ?? '')
}

/** Screens that are not tabs but have their own entries. Each must exist as a file, or the test fails. */
const START_SCREENS: { id: string; file: string }[] = [
  { id: 'setup', file: 'src/renderer/src/setup/SetUp.tsx' },
  { id: 'kept-backups', file: 'src/renderer/src/KeptBackups.tsx' },
  // The parts of Settings that have Help entries (src/renderer/src/Settings.tsx, core/settings-parts.ts).
  { id: 'settings-how-much', file: 'src/renderer/src/Settings.tsx' },
  { id: 'settings-colours', file: 'src/renderer/src/Settings.tsx' },
  { id: 'settings-safe-files', file: 'src/renderer/src/Settings.tsx' }
]
function startScreens(): string[] {
  return START_SCREENS.map((screen) => {
    readFileSync(`${ROOT}${screen.file}`, 'utf8')
    return screen.id
  })
}

/** Tool ids: the id inside each tools/<name>/tool.tsx. A folder without one is reported as a problem. */
function toolIds(): { ids: string[]; missing: string[] } {
  const ids: string[] = []
  const missing: string[] = []
  for (const name of readdirSync(TOOLS_DIR, { withFileTypes: true })) {
    if (!name.isDirectory()) continue
    let src: string
    try {
      src = readFileSync(`${TOOLS_DIR}${name.name}/tool.tsx`, 'utf8')
    } catch {
      continue
    }
    const at = src.indexOf('export const tool')
    const match = at >= 0 ? /id: '([a-z0-9-]+)'/.exec(src.slice(at)) : null
    if (match?.[1]) ids.push(match[1])
    else missing.push(name.name)
  }
  return { ids, missing }
}

describe('help coverage', () => {
  const entries = loadEntries()
  const ids = new Set(entries.map((e) => e.id))
  const { ids: tools, missing } = toolIds()
  const pages = [...pageIds(), ...startScreens()]

  it('finds the pages and tools it checks', () => {
    expect(pages.length).toBeGreaterThan(0)
    expect(tools.length).toBeGreaterThan(0)
    expect(missing, `tool folders with no id: ${missing.join(', ')}`).toEqual([])
  })

  it('gives every page and tool at least one entry', () => {
    const covered = new Set(entries.map((e) => e.where).filter((w): w is string => w !== null))
    const uncovered = [...pages, ...tools].filter((target) => !covered.has(target))
    expect(uncovered, `no entry for: ${uncovered.join(', ')}`).toEqual([])
  })

  it('points every where at a real page or tool, and every link at a real entry', () => {
    const targets = new Set([...pages, ...tools])
    const badWhere = entries.filter((e) => e.where !== null && !targets.has(e.where)).map((e) => `${e.id} -> ${e.where}`)
    const badLinks = entries.flatMap((e) => e.links.filter((l) => !ids.has(l)).map((l) => `${e.id} -> ${l}`))
    expect(badWhere, `where leads nowhere: ${badWhere.join(', ')}`).toEqual([])
    expect(badLinks, `link leads nowhere: ${badLinks.join(', ')}`).toEqual([])
  })

  it('keeps the search test phrases on real entries', () => {
    const phrases = JSON.parse(readFileSync(`${ROOT}test/fixtures/help-phrases.json`, 'utf8')) as { phrase: string; id: string }[]
    expect(phrases.length).toBeGreaterThanOrEqual(60)
    const gone = phrases.filter((p) => !ids.has(p.id)).map((p) => p.id)
    expect(gone, `phrases point at missing entries: ${gone.join(', ')}`).toEqual([])
  })
})
