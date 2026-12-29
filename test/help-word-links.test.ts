/*
 * The word cards on the real screens (issue #361): every <HelpWord id="…"> names an entry that exists, and a screen
 * links the same word at most once. Read as text, so it runs on every system.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { readHelpFiles } from '../src/core/help'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const HELP_DIR = `${ROOT}data/help/`
const RENDERER = `${ROOT}src/renderer/src/`

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = `${dir}${name}`
    return statSync(path).isDirectory() ? walk(`${path}/`) : /\.tsx$/.test(name) ? [path] : []
  })
}

const ids = new Set(
  (() => {
    const r = readHelpFiles(readdirSync(HELP_DIR).map((name) => ({ name, text: readFileSync(`${HELP_DIR}${name}`, 'utf8') })))
    if (!r.ok) throw new Error(r.problems.join('\n'))
    return r.entries.map((e) => e.id)
  })()
)

const files = walk(RENDERER).map((path) => ({ path, text: readFileSync(path, 'utf8') }))
const uses = files.map((f) => ({ path: f.path, ids: [...f.text.matchAll(/<HelpWord id="([a-z0-9-]+)"/g)].map((m) => m[1] ?? '') }))

describe('word cards on the real screens', () => {
  it('finds word cards on the screens', () => {
    expect(uses.reduce((n, u) => n + u.ids.length, 0)).toBeGreaterThanOrEqual(5)
  })

  it('names only entries that exist', () => {
    const missing = uses.flatMap((u) => u.ids.filter((id) => !ids.has(id)).map((id) => `${u.path}: ${id}`))
    expect(missing).toEqual([])
  })

  it('links the same word at most once per screen', () => {
    const twice = uses.flatMap((u) => {
      const seen = new Set<string>()
      return u.ids.filter((id) => (seen.has(id) ? true : (seen.add(id), false))).map((id) => `${u.path}: ${id}`)
    })
    expect(twice).toEqual([])
  })
})
