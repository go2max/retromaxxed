import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bundledEntries } from '../src/core/compatibility'
import { entryProblems, fileProblems } from '../src/core/compatibility-format'

const ROOT = join(__dirname, '..')
const DIR = join(ROOT, 'data', 'compatibility')

describe('data/compatibility files', () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith('.json'))

  it('has one JSON file per console, and each passes the format check', () => {
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const data = JSON.parse(readFileSync(join(DIR, file), 'utf8')) as unknown
      expect(fileProblems(file, data), `data/compatibility/${file}`).toEqual([])
    }
  })

  it('bundles only entries that pass the check', () => {
    const count = files.reduce((n, f) => n + (JSON.parse(readFileSync(join(DIR, f), 'utf8')) as unknown[]).length, 0)
    expect(bundledEntries()).toHaveLength(count)
  })

  it('has an example in the contributor guide that passes the check, without becoming a result', () => {
    const doc = readFileSync(join(ROOT, 'docs', 'compatibility-guide.md'), 'utf8')
    const block = /```json\r?\n([\s\S]*?)\r?\n```/.exec(doc)
    expect(block).not.toBeNull()
    const example = JSON.parse(block![1]!) as unknown
    expect(entryProblems(example, 'n64')).toEqual([])
    expect(doc).toContain('made-up example')
  })
})
