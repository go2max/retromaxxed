import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const read = (file: string) => readFileSync(join(root, file), 'utf8')

describe('credits', () => {
  it('names every library the app ships with (package.json dependencies) in CREDITS.md', () => {
    const pkg = JSON.parse(read('package.json')) as { dependencies?: Record<string, string> }
    const names = Object.keys(pkg.dependencies ?? {})
    // Guard against an empty read: the app ships with at least one library.
    expect(names.length).toBeGreaterThan(0)
    const credits = read('CREDITS.md')
    const missing = names.filter((name) => !credits.includes(`\`${name}\``))
    expect(missing).toEqual([])
  })

  it('names the bundled programs and the runtime', () => {
    const credits = read('CREDITS.md')
    expect(credits).toMatch(/7-Zip/)
    expect(credits).toMatch(/Electron/)
  })

  it('links the policy and credits from the README and the contributor guide', () => {
    for (const file of ['README.md', 'CONTRIBUTING.md']) {
      const text = read(file)
      expect(text, file).toMatch(/\(docs\/content-policy\.md\)/)
      expect(text, file).toMatch(/\(CREDITS\.md\)/)
    }
  })
})
