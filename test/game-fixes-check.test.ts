import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const script = join(root, 'scripts', 'check-game-fixes.mjs')
let dir = ''
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'rk3326-fixes-check-'))
})
afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

function run(file?: string) {
  return spawnSync(process.execPath, [script, ...(file ? [file] : [])], { encoding: 'utf8', timeout: 60_000 })
}

describe('the list check script', () => {
  it('passes on the list in this repository', () => {
    const r = run()
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain('The list is valid')
  })

  it('fails with the problem named, for a bad list', () => {
    const p = join(dir, 'bad.json')
    writeFileSync(p, JSON.stringify({ format: 'rk3326-game-fixes', version: 1, entries: [{ console: 'gba' }] }))
    const r = run(p)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('entries[0].title: missing')
  })

  it('fails when the file is not JSON, and says so', () => {
    const p = join(dir, 'broken.json')
    writeFileSync(p, '{ not json')
    const r = run(p)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('could not be read as JSON')
  })

  it('fails for a file that does not exist, and does not say it is fine', () => {
    const r = run(join(dir, 'missing.json'))
    expect(r.status).not.toBe(0)
    expect(r.stdout).not.toContain('is valid')
  })
})
