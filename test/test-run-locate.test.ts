import { describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { UNAVAILABLE_TEXT, harnessFolderFor, locateHarness, parseChecksumLine } from '../src/core/test-run/locate.js'

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')

/** Writes a folder the way stage.mjs does: program, harness.sha256, licence. Returns the folder. */
async function stageFolder(root: string, folder: string, name: string, program: Buffer, checksumOverride?: string) {
  const dir = join(root, folder)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, name), program)
  await writeFile(join(dir, 'harness.sha256'), checksumOverride ?? `${sha(program)}  ${name}\n`)
  await writeFile(join(dir, 'LICENSE-mGBA.txt'), 'licence')
  return dir
}

describe('harnessFolderFor', () => {
  it('names the four builds and nothing else', () => {
    expect(harnessFolderFor('win32', 'x64')).toBe('win-x64')
    expect(harnessFolderFor('darwin', 'arm64')).toBe('mac-arm64')
    expect(harnessFolderFor('darwin', 'x64')).toBe('mac-x64')
    expect(harnessFolderFor('linux', 'x64')).toBe('linux-x64')
    expect(harnessFolderFor('linux', 'arm64')).toBeNull()
    expect(harnessFolderFor('win32', 'arm64')).toBeNull()
    expect(harnessFolderFor('freebsd', 'x64')).toBeNull()
  })
})

describe('parseChecksumLine', () => {
  it('accepts the sha256sum form only', () => {
    const hex = 'a'.repeat(64)
    expect(parseChecksumLine(`${hex}  harness\n`)).toEqual({ sha256: hex, name: 'harness' })
    expect(parseChecksumLine(`${hex}  harness.exe`)).toEqual({ sha256: hex, name: 'harness.exe' })
    expect(parseChecksumLine(`${hex} harness`)).toBeNull() // one space, not two
    expect(parseChecksumLine(`${hex.toUpperCase()}  harness`)).toBeNull()
    expect(parseChecksumLine(`${hex}  ../harness`)).toBeNull()
    expect(parseChecksumLine('')).toBeNull()
  })
})

describe('locateHarness', () => {
  it('finds the packaged program when its checksum matches', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rk-locate-'))
    try {
      const program = Buffer.from('made-up program bytes')
      await stageFolder(root, 'test-run', 'harness', program)
      const r = await locateHarness({ isPackaged: true, resourcesPath: root, platform: 'linux', arch: 'x64' })
      expect(r.ok).toBe(true)
      if (r.ok) {
        expect(r.source).toBe('packaged')
        expect(r.folder).toBe('linux-x64')
        expect(r.sha256).toBe(sha(program))
        expect(r.path).toBe(join(root, 'test-run', 'harness'))
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('finds the developer copy under build/test-run/<os>-<arch>', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rk-locate-'))
    try {
      const program = Buffer.from('dev program')
      await stageFolder(join(root, 'build', 'test-run'), 'mac-arm64', 'harness', program)
      const r = await locateHarness({ isPackaged: false, projectRoot: root, platform: 'darwin', arch: 'arm64' })
      expect(r.ok && r.source).toBe('developer')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('says "not available" when the program was changed after staging', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rk-locate-'))
    try {
      await stageFolder(root, 'test-run', 'harness', Buffer.from('original'))
      await writeFile(join(root, 'test-run', 'harness'), Buffer.from('changed'))
      const r = await locateHarness({ isPackaged: true, resourcesPath: root, platform: 'linux', arch: 'x64' })
      expect(r).toEqual({ ok: false, reason: 'checksum-mismatch', text: UNAVAILABLE_TEXT })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('says "not available" when there is no folder at all', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rk-locate-'))
    try {
      const r = await locateHarness({ isPackaged: true, resourcesPath: root, platform: 'linux', arch: 'x64' })
      expect(r).toEqual({ ok: false, reason: 'missing', text: UNAVAILABLE_TEXT })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('refuses a checksum file that names another program', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rk-locate-'))
    try {
      const program = Buffer.from('p')
      await stageFolder(root, 'test-run', 'harness', program, `${sha(program)}  harness.exe\n`)
      const r = await locateHarness({ isPackaged: true, resourcesPath: root, platform: 'linux', arch: 'x64' })
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.reason).toBe('checksum-file')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('wants harness.exe on Windows', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rk-locate-'))
    try {
      const program = Buffer.from('win')
      await stageFolder(root, 'test-run', 'harness.exe', program)
      const r = await locateHarness({ isPackaged: true, resourcesPath: root, platform: 'win32', arch: 'x64' })
      expect(r.ok && r.path.endsWith('harness.exe')).toBe(true)
      // Same folder, but the Linux name is not accepted there.
      const bad = await stageFolder(join(root, 'other'), 'test-run', 'harness', program)
      expect(bad).toBeTruthy()
      const r2 = await locateHarness({ isPackaged: true, resourcesPath: join(root, 'other'), platform: 'win32', arch: 'x64' })
      expect(r2.ok).toBe(false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('says "not available" for a platform with no build, without reading anything', async () => {
    const r = await locateHarness({
      isPackaged: true,
      resourcesPath: '/nowhere',
      platform: 'linux',
      arch: 'arm64',
      readText: async () => {
        throw new Error('must not be read')
      },
    })
    expect(r).toEqual({ ok: false, reason: 'no-build-for-this-computer', text: UNAVAILABLE_TEXT })
  })

  it('says "not available" when the packaged app has no resources path', async () => {
    const r = await locateHarness({ isPackaged: true, platform: 'linux', arch: 'x64' })
    expect(r.ok).toBe(false)
  })
})
