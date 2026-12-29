import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/*
 * Every "docs/decisions/<file>" named in the code, the scripts, the tests and the docs must be a real file.
 * A decision that is renamed or deleted must not leave dead links behind. Paths are matched with "/" only.
 */

const REPO = fileURLToPath(new URL('..', import.meta.url))
const ROOTS = ['src', 'handheld', 'docs', 'scripts', 'test', 'data', 'CONTRIBUTING.md', 'README.md']
const EXTENSIONS = /\.(md|ts|tsx|mjs|cjs|js|sh|json)$/
const SKIP_FOLDERS = new Set(['node_modules', '.git', 'out', 'dist', 'build', 'release'])
const THIS_FILE = 'test/decision-links.test.ts'
const DECISION_LINK = /docs\/decisions\/[A-Za-z0-9._-]+\.md/g

/** Every file under the roots that may name a decision, as "/" paths relative to the repository. */
function filesToCheck(): string[] {
  const found: string[] = []
  const walk = (relative: string): void => {
    const full = resolve(REPO, relative)
    if (statSync(full).isDirectory()) {
      for (const entry of readdirSync(full)) {
        if (SKIP_FOLDERS.has(entry)) continue
        walk(`${relative}/${entry}`)
      }
    } else if (EXTENSIONS.test(relative) && relative !== THIS_FILE) {
      found.push(relative)
    }
  }
  for (const root of ROOTS) {
    if (existsSync(resolve(REPO, root))) walk(root)
    else throw new Error(`The repository folder or file "${root}" is missing, so decision links cannot be checked.`)
  }
  return found
}

describe('decision links', () => {
  const files = filesToCheck()

  it('reads a useful number of files and finds the decision links', () => {
    expect(files.length).toBeGreaterThan(50)
    const named = files.flatMap((file) => readFileSync(resolve(REPO, file), 'utf8').match(DECISION_LINK) ?? [])
    expect(named.length).toBeGreaterThan(0)
  })

  it('every docs/decisions path named in the code and docs exists as a file', () => {
    const missing: string[] = []
    for (const file of files) {
      const text = readFileSync(resolve(REPO, file), 'utf8')
      for (const link of new Set(text.match(DECISION_LINK) ?? [])) {
        const target = resolve(REPO, link)
        if (!existsSync(target) || !statSync(target).isFile()) missing.push(`${file} names ${link}`)
      }
    }
    expect(missing).toEqual([])
  })

  it('the settings decision document (002) exists', () => {
    expect(existsSync(resolve(REPO, 'docs/decisions/002-settings-access.md'))).toBe(true)
  })
})
