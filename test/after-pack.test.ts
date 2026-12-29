import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { default: afterPack } = require('../scripts/after-pack.cjs') as { default: (context: unknown) => Promise<void> }
const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))

function app(harness: boolean): { root: string; context: unknown } {
  const root = mkdtempSync(join(tmpdir(), 'after-pack-'))
  dirs.push(root)
  const zip = join(root, 'app', 'node_modules', '7zip-bin', 'linux', 'x64')
  mkdirSync(zip, { recursive: true })
  writeFileSync(join(zip, '7za'), 'x', { mode: 0o644 })
  if (harness) {
    mkdirSync(join(root, 'test-run'))
    writeFileSync(join(root, 'test-run', 'harness'), 'x', { mode: 0o644 })
  }
  return { root, context: { appOutDir: root, packager: { getResourcesDir: (dir: string) => dir } } }
}

describe.skipIf(process.platform === 'win32')('after packaging', () => {
  it('the archive program and the game test program can be started', async () => {
    const { root, context } = app(true)
    await afterPack(context)
    expect(statSync(join(root, 'test-run', 'harness')).mode & 0o111).toBe(0o111)
    expect(statSync(join(root, 'app', 'node_modules', '7zip-bin', 'linux', 'x64', '7za')).mode & 0o111).toBe(0o111)
  })
  it('a build without the game test program is fine', async () => {
    await expect(afterPack(app(false).context)).resolves.toBeUndefined()
  })
})

it('signing on a Mac leaves the game test program alone, so its checksum stays right', () => {
  expect(readFileSync(join(__dirname, '..', 'electron-builder.yml'), 'utf8')).toMatch(/signIgnore:\s+- \/test-run\/harness\$/)
})
