import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BIOS_TABLE, checkBiosFiles, MAX_BIOS_BYTES, safeName, type BiosConsoleResult, type BiosTable } from '../src/core/bios-check'

/** Made-up BIOS contents, so no real file is needed. The table below lists their checksums. */
const GOOD_CD_U = Buffer.from('pretend Sega CD US startup software')
const GOOD_PSX = Buffer.from('pretend PlayStation startup software')
const md5 = (bytes: Buffer) => createHash('md5').update(bytes).digest('hex')

const TABLE: BiosTable = {
  consoles: {
    segacd: {
      name: 'Sega CD',
      folders: ['bios', 'segacd'],
      cores: ['Test core'],
      affects: 'Test games.',
      files: [
        { name: 'bios_CD_U.bin', requirement: 'required', group: 'segacd-region', versions: [{ md5: md5(GOOD_CD_U), version: 'Test US BIOS', source: 'test' }] },
        { name: 'bios_CD_E.bin', requirement: 'required', group: 'segacd-region', versions: [] }
      ]
    },
    psx: {
      name: 'PlayStation',
      folders: ['bios', 'psx'],
      cores: ['Test core'],
      affects: 'Test games.',
      files: [{ name: 'scph5501.bin', requirement: 'optional', versions: [{ md5: md5(GOOD_PSX), version: 'Test PS1 BIOS', source: 'test' }] }]
    }
  }
}

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-bios-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function put(folder: string, name: string, bytes: Buffer | string) {
  const dir = folder ? join(root, folder) : root
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, name), bytes)
}

function consoleNamed(report: { consoles: BiosConsoleResult[] }, folder: string): BiosConsoleResult {
  const found = report.consoles.find((c) => c.folder === folder)
  if (!found) throw new Error(`no console ${folder}`)
  return found
}

describe('BIOS checks', () => {
  it('shows a known-good file as correct', async () => {
    await put('bios', 'bios_CD_U.bin', GOOD_CD_U)
    const report = await checkBiosFiles(root, { table: TABLE })
    const slot = consoleNamed(report, 'segacd').slots[0]!
    expect(slot.status).toBe('correct')
    expect(slot.level).toBe('ok')
    expect(slot.found).toBe('bios_CD_U.bin')
    expect(slot.message).toContain('Test US BIOS')
  })

  it('shows the same file with one changed byte as an unrecognised version', async () => {
    const changed = Buffer.from(GOOD_CD_U)
    changed[3] = changed[3]! ^ 0x01
    await put('bios', 'bios_CD_U.bin', changed)
    const slot = consoleNamed(await checkBiosFiles(root, { table: TABLE }), 'segacd').slots[0]!
    expect(slot.status).toBe('unrecognised')
    expect(slot.level).toBe('note')
  })

  it('reports a missing required file with its exact name and folder', async () => {
    await put('segacd', 'game.cue', 'FILE "game.bin" BINARY')
    const report = await checkBiosFiles(root, { table: TABLE })
    const slot = consoleNamed(report, 'segacd').slots[0]!
    expect(slot.status).toBe('missing')
    expect(slot.level).toBe('problem')
    expect(slot.expected).toBe('bios_CD_U.bin or bios_CD_E.bin')
    expect(slot.folder).toBe('bios')
    expect(slot.message).toContain('bios folder')
    expect(consoleNamed(report, 'segacd').level).toBe('problem')
  })

  it('does not report a missing optional file as an error', async () => {
    await put('psx', 'game.cue', 'FILE "game.bin" BINARY')
    const report = await checkBiosFiles(root, { table: TABLE })
    const slot = consoleNamed(report, 'psx').slots[0]!
    expect(slot.status).toBe('not-there')
    expect(slot.level).toBe('ok')
    expect(consoleNamed(report, 'psx').level).toBe('ok')
  })

  it('accepts any one file of a group', async () => {
    await put('bios', 'bios_CD_E.bin', 'not checked, no checksum listed')
    const report = await checkBiosFiles(root, { table: TABLE })
    const slots = consoleNamed(report, 'segacd').slots
    expect(slots).toHaveLength(1)
    expect(slots[0]!.status).toBe('present')
    expect(slots[0]!.level).toBe('ok')
  })

  it('says a file with the right checksum but another name has the wrong name', async () => {
    await put('bios', 'my_sega_bios.bin', GOOD_CD_U)
    const slot = consoleNamed(await checkBiosFiles(root, { table: TABLE }), 'segacd').slots[0]!
    expect(slot.status).toBe('wrong-name')
    expect(slot.found).toBe('my_sega_bios.bin')
    expect(slot.message).toContain('bios_CD_U.bin')
  })

  it('says a file in the wrong place belongs in the bios folder', async () => {
    await put('', 'scph5501.bin', GOOD_PSX)
    await put('psx', 'game.cue', 'FILE "game.bin" BINARY')
    const slot = consoleNamed(await checkBiosFiles(root, { table: TABLE }), 'psx').slots[0]!
    expect(slot.status).toBe('wrong-folder')
    expect(slot.message).toContain('bios folder')
  })

  it('gives a clear note when there is no bios folder', async () => {
    await put('segacd', 'game.cue', 'FILE "game.bin" BINARY')
    const report = await checkBiosFiles(root, { table: TABLE })
    expect(report.hasBiosFolder).toBe(false)
    expect(report.notes.join(' ')).toContain('no bios folder')
  })

  it('does not follow or count symbolic links', async () => {
    await put('bios', 'real.txt', 'hello')
    let linked = true
    try {
      await symlink(join(root, 'bios', 'real.txt'), join(root, 'bios', 'bios_CD_U.bin'))
    } catch {
      linked = false
    }
    if (!linked) return
    // The link is not a file, so nothing is found and the console is left out of the report.
    const report = await checkBiosFiles(root, { table: TABLE })
    expect(report.consoles.find((c) => c.folder === 'segacd')).toBeUndefined()
  })

  it('does not read a file too large to check, and does not fail', async () => {
    const big = Buffer.alloc(MAX_BIOS_BYTES + 1, 1)
    await put('bios', 'bios_CD_U.bin', big)
    const slot = consoleNamed(await checkBiosFiles(root, { table: TABLE }), 'segacd').slots[0]!
    expect(slot.status).toBe('present')
    expect(slot.message).toContain('too large')
  })

  it('shows a long card name cut short', async () => {
    await put('bios', `${'x'.repeat(200)}.bin`, GOOD_CD_U)
    const slot = consoleNamed(await checkBiosFiles(root, { table: TABLE }), 'segacd').slots[0]!
    expect(slot.status).toBe('wrong-name')
    expect(slot.found!.length).toBeLessThanOrEqual(124)
  })

  it('removes control characters from names shown as text', () => {
    expect(safeName('a\u0007b\u001fc')).toBe('a?b?c')
    expect(safeName('x'.repeat(200))).toBe(`${'x'.repeat(120)}...`)
  })

  it('leaves the card unchanged by looking', async () => {
    await put('bios', 'bios_CD_U.bin', GOOD_CD_U)
    await put('psx', 'scph5501.bin', GOOD_PSX)
    const before = await listing(root)
    await checkBiosFiles(root, { table: TABLE })
    await checkBiosFiles(root, { table: TABLE })
    expect(await listing(root)).toEqual(before)
  })

  it('stays quick with 10,000 games in a console folder', async () => {
    await mkdir(join(root, 'psx'), { recursive: true })
    const names = Array.from({ length: 10_000 }, (_, i) => `game${i}.bin`)
    for (let i = 0; i < names.length; i += 500) {
      await Promise.all(names.slice(i, i + 500).map((n) => writeFile(join(root, 'psx', n), '')))
    }
    const report = await checkBiosFiles(root, { table: TABLE })
    expect(consoleNamed(report, 'psx').slots[0]!.status).toBe('not-there')
  })

  it('ships a table whose checksums are all 32 hex characters with a source', () => {
    for (const entry of Object.values(BIOS_TABLE.consoles)) {
      expect(entry.folders[0]).toBe('bios')
      for (const file of entry.files) {
        for (const version of file.versions) {
          expect(version.md5).toMatch(/^[0-9a-f]{32}$/)
          expect(version.source.length).toBeGreaterThan(0)
        }
      }
    }
  })

  it('returns an empty list for a folder with no consoles', async () => {
    const report = await checkBiosFiles(root)
    expect(report.consoles).toEqual([])
  })
})

/** Every file's name, size and change time, so a change anywhere shows up. */
async function listing(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = `${prefix}${entry.name}`
    if (entry.isDirectory()) out.push(...(await listing(join(dir, entry.name), `${rel}/`)))
    else {
      const info = await stat(join(dir, entry.name))
      out.push(`${rel} ${info.size} ${info.mtimeMs}`)
    }
  }
  return out.sort()
}
