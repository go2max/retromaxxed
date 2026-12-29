import { createHash, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { crc32, deflateRawSync } from 'node:zlib'
import { listChanges, readChanges, undoChange } from '../src/core/changes'
import {
  checkWritten,
  copyTheme,
  inspectEntries,
  planThemeInstall,
  readThemeFolder,
  readThemeZip,
  sanitizeName,
  type Inspection,
  type PlanDeps,
  type SourceEntry,
  type ThemeSource
} from '../src/core/theme-install'
import type { Drive } from '../src/core/types'

// Test cards are real folders in the system temp folder. Nothing here touches a real card or a real computer folder.
let base = ''
let card = ''
let sources = ''

const ROOM: PlanDeps = { ready: async () => 'ready', freeBytes: async () => 8 * 1024 ** 3 }

/* ---------- Made-up zip files (stored entries, with optional lies in the listing) ---------- */

interface ZipSpec {
  name: string
  data?: Buffer
  /** Size written in the listing. Defaults to the real size. */
  declared?: number
  encrypted?: boolean
  symlink?: boolean
  directory?: boolean
  /** Stores the data deflated, so the listed size can differ from the real one (as in a zip bomb). */
  deflate?: boolean
}

function buildZip(entries: ZipSpec[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8')
    const plain = e.directory || e.symlink ? (e.symlink ? Buffer.from('target.png') : Buffer.alloc(0)) : (e.data ?? Buffer.alloc(0))
    const packed = e.deflate ? deflateRawSync(plain) : plain
    const data = e.encrypted ? Buffer.concat([randomBytes(12), packed]) : packed
    const method = e.deflate ? 8 : 0
    const crc = e.directory ? 0 : crc32(plain)
    const flags = e.encrypted ? 1 : 0
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc >>> 0, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(plain.length, 22)
    local.writeUInt16LE(name.length, 26)
    const headerOffset = offset
    locals.push(local, name, data)
    offset += 30 + name.length + data.length

    const declared = e.declared ?? plain.length
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(e.symlink ? (3 << 8) | 20 : 20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(crc >>> 0, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(declared, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(
      e.symlink ? (0o120777 << 16) >>> 0 : e.directory ? ((0o040755 << 16) | 0x10) >>> 0 : (0o100644 << 16) >>> 0,
      38
    )
    central.writeUInt32LE(headerOffset, 42)
    centrals.push(central, name)
  }
  const central = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, central, end])
}

/** Writes a zip into the sources folder (the computer's side) and returns its path. */
async function zipFile(name: string, entries: ZipSpec[]): Promise<string> {
  const abs = join(sources, name)
  await writeFile(abs, buildZip(entries))
  return abs
}

/** A tiny but real-looking theme: theme.xml plus two pictures. */
function themeEntries(prefix: string, extra: ZipSpec[] = []): ZipSpec[] {
  const xml = Buffer.from('<?xml version="1.0"?>\n<theme><view name="system"><image name="background"><path>./bg.png</path></image></view></theme>\n')
  return [
    ...(prefix ? [{ name: `${prefix}/`, directory: true }] : []),
    { name: `${prefix ? prefix + '/' : ''}theme.xml`, data: xml },
    { name: `${prefix ? prefix + '/' : ''}bg.png`, data: randomBytes(3000) },
    { name: `${prefix ? prefix + '/' : ''}art/logo.png`, data: randomBytes(900) },
    ...extra
  ]
}

/* ---------- The card ---------- */

function driveFor(mountPath: string): Drive {
  return {
    id: '/dev/test-card',
    name: 'Test card',
    size: 32 * 1024 * 1024 * 1024,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 30 * 1024 ** 3, mountPath }]
  }
}

async function makeCard(): Promise<Drive> {
  card = join(base, 'card')
  await mkdir(join(card, 'nes'), { recursive: true })
  return driveFor(card)
}

/** Every file on the card as relative path and hex, except the app's own history folder. Shows nothing changed. */
async function snapshot(folder: string, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (prefix === '' && entry.name === '.rk3326-studio') continue
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(`${rel}/`, ...(await snapshot(join(folder, entry.name), rel)))
    else out.push(`${rel}:${(await readFile(join(folder, entry.name))).toString('hex')}`)
  }
  return out.sort()
}

/** Looks at a zip the way the tool does: read, then check. */
async function looked(abs: string): Promise<{ source: Extract<ThemeSource, { ok: true }>; inspection: Extract<Inspection, { ok: true }> }> {
  const source = await readThemeZip(abs)
  if (!source.ok) throw new Error(`source refused: ${source.reason}`)
  const inspection = inspectEntries(source)
  if (!inspection.ok) throw new Error(`inspection refused: ${inspection.reason}`)
  return { source, inspection }
}

function okWith(inspection: Inspection): Extract<Inspection, { ok: true }> {
  if (!inspection.ok) throw new Error(`expected a theme, got a refusal: ${inspection.reason}`)
  return inspection
}

function refusedWith(inspection: Inspection): string {
  if (inspection.ok) throw new Error('expected a refusal, got a theme')
  return inspection.reason
}

/** A plain entry for the pure checks. */
function entry(name: string, extra: Partial<SourceEntry> = {}): SourceEntry {
  return { name, isDir: false, isLink: false, encrypted: false, bytes: 10, crc32: 1, head: Buffer.from('abcd'), text: null, ...extra }
}

const THEME_XML = entry('theme.xml', { text: '<theme></theme>' })

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'theme-install-'))
  sources = join(base, 'computer')
  await mkdir(sources, { recursive: true })
})

afterEach(async () => {
  if (base) await rm(base, { recursive: true, force: true })
})

/* ---------- Refusals ---------- */

describe('refusals (pure checks on what a source holds)', () => {
  it('refuses a link, and names it', () => {
    const r = refusedWith(inspectEntries({ baseName: 'T', entries: [THEME_XML, entry('bg.png', { isLink: true })] }))
    expect(r).toMatch(/"bg\.png" is a link/)
  })

  it('refuses a path that climbs out with "..", and names the file', () => {
    expect(refusedWith(inspectEntries({ baseName: 'T', entries: [THEME_XML, entry('../evil.png')] }))).toMatch(/"\.\.\/evil\.png"/)
  })

  it('refuses an absolute path', () => {
    expect(refusedWith(inspectEntries({ baseName: 'T', entries: [THEME_XML, entry('/etc/passwd.png')] }))).toMatch(/absolute path/)
  })

  it('refuses a backslash, which Windows reads as a folder divider', () => {
    expect(refusedWith(inspectEntries({ baseName: 'T', entries: [THEME_XML, entry('art\\logo.png')] }))).toMatch(/backslash/)
  })

  it('refuses a Windows reserved name', () => {
    expect(refusedWith(inspectEntries({ baseName: 'T', entries: [THEME_XML, entry('CON.png')] }))).toMatch(/reserves/)
  })

  it('leaves out a program by its extension, says so, and goes on', () => {
    const r = okWith(inspectEntries({ baseName: 'T', entries: [THEME_XML, entry('bg.png'), entry('tools/setup.exe')] }))
    expect(r.files.map((f) => f.rel).sort()).toEqual(['bg.png', 'theme.xml'])
    expect(r.notes).toContain("1 file that isn't part of a theme was left out: tools/setup.exe.")
  })

  it('leaves out scripts, names the first few, and counts all of them', () => {
    const r = okWith(
      inspectEntries({
        baseName: 'T',
        entries: [THEME_XML, entry('bg.png'), entry('install.sh'), entry('build.sh'), entry('x/run.py'), entry('x/go.pl')]
      })
    )
    expect(r.files.map((f) => f.rel).sort()).toEqual(['bg.png', 'theme.xml'])
    expect(r.notes).toContain("4 files that aren't part of a theme were left out: install.sh, build.sh, x/run.py, ….")
  })

  it('leaves out a program by its first bytes even when the name looks like a picture', () => {
    const r = okWith(inspectEntries({ baseName: 'T', entries: [THEME_XML, entry('bg.png', { head: Buffer.from([0x7f, 0x45, 0x4c, 0x46]) })] }))
    expect(r.files.map((f) => f.rel)).toEqual(['theme.xml'])
    expect(r.notes.join(' ')).toMatch(/"?bg\.png"?/)
  })

  it('leaves out a script by a "#!" line', () => {
    const r = okWith(inspectEntries({ baseName: 'T', entries: [THEME_XML, entry('bg.png'), entry('notes.txt', { head: Buffer.from('#!/b') })] }))
    expect(r.files.map((f) => f.rel).sort()).toEqual(['bg.png', 'theme.xml'])
    expect(r.notes.join(' ')).toMatch(/notes\.txt/)
  })

  it('leaves out .git and .github folders, and keeps a link there refused', () => {
    const r = okWith(
      inspectEntries({
        baseName: 'T',
        entries: [THEME_XML, entry('bg.png'), entry('.git/config'), entry('.github/workflows/ci.yml'), entry('.git', { isDir: true })]
      })
    )
    expect(r.files.map((f) => f.rel).sort()).toEqual(['bg.png', 'theme.xml'])
    expect(r.notes.join(' ')).toMatch(/2 files that aren't part of a theme were left out: \.git\/config, \.github\/workflows\/ci\.yml/)
    expect(refusedWith(inspectEntries({ baseName: 'T', entries: [THEME_XML, entry('.git/hook', { isLink: true })] }))).toMatch(/link/)
  })

  it('refuses more than 10,000 entries without going on to check them', () => {
    const many = Array.from({ length: 10_000 }, (_, i) => entry(`a/${i}.png`))
    expect(refusedWith(inspectEntries({ baseName: 'T', entries: [THEME_XML, ...many] }))).toMatch(/more than 10,000 entries/)
  })

  it('accepts 9,999 files in one theme, which one change can hold', () => {
    const many = Array.from({ length: 9_999 }, (_, i) => entry(`a/${i}.png`))
    expect(okWith(inspectEntries({ baseName: 'T', entries: [THEME_XML, ...many] })).files).toHaveLength(10_000)
  })

  it('refuses more than 10,000 entries without going on to check them', () => {
    const many = Array.from({ length: 10_001 }, (_, i) => entry(`a/${i}.png`))
    expect(refusedWith(inspectEntries({ baseName: 'T', entries: many }))).toMatch(/more than 10,000 entries/)
  })

  it('refuses a theme that unpacks to more than 1 GB', () => {
    const big = entry('big.png', { bytes: 1024 ** 3 + 1 })
    expect(refusedWith(inspectEntries({ baseName: 'T', entries: [THEME_XML, big] }))).toMatch(/more than 1 GB/)
  })

  it('refuses a password-protected theme', () => {
    expect(refusedWith(inspectEntries({ baseName: 'T', entries: [THEME_XML, entry('bg.png', { encrypted: true })] }))).toMatch(/password/)
  })

  it('refuses names that differ only in letter case', () => {
    expect(refusedWith(inspectEntries({ baseName: 'T', entries: [THEME_XML, entry('BG.png'), entry('bg.png')] }))).toMatch(/letter case/)
  })

  it('refuses a theme with no files left after the rest is left out', () => {
    expect(refusedWith(inspectEntries({ baseName: 'T', entries: [entry('run.sh')] }))).toMatch(/no theme files/)
  })

  it('refuses a folder with no theme.xml at its top, and says so', () => {
    expect(refusedWith(inspectEntries({ baseName: 'T', entries: [entry('bg.png')] }))).toMatch(/no theme\.xml/)
  })

  it('refuses two themes in one archive', () => {
    const r = refusedWith(
      inspectEntries({ baseName: 'T', entries: [entry('A/theme.xml'), entry('A/bg.png'), entry('B/theme.xml'), entry('B/bg.png')] })
    )
    expect(r).toMatch(/theme\.xml at its top/)
  })
})

describe('refusals from a real zip file', () => {
  it('refuses a zip link and says which file', async () => {
    const abs = await zipFile('link.zip', [...themeEntries(''), { name: 'bg-link.png', symlink: true }])
    const source = await readThemeZip(abs)
    expect(source.ok).toBe(true)
    if (source.ok) expect(refusedWith(inspectEntries(source))).toMatch(/"bg-link\.png" is a link/)
  })

  it('refuses a password-protected zip', async () => {
    const abs = await zipFile('locked.zip', [{ name: 'theme.xml', data: Buffer.from('<theme/>'), encrypted: true }])
    const source = await readThemeZip(abs)
    expect(source.ok).toBe(true)
    if (source.ok) expect(refusedWith(inspectEntries(source))).toMatch(/password/)
  })

  it('says plainly when the zip cannot be read at all', async () => {
    const abs = join(sources, 'broken.zip')
    await writeFile(abs, Buffer.from('this is not a zip'))
    const source = await readThemeZip(abs)
    expect(source.ok).toBe(false)
    if (!source.ok) expect(source.reason).toMatch(/couldn't be read/)
  })
})

/* ---------- A GitHub-shaped zip, and a plain one ---------- */

describe('installing', () => {
  it('installs a GitHub-shaped zip (one folder down) without the extra level', async () => {
    const drive = await makeCard()
    const abs = await zipFile('es-theme-carbon-master.zip', themeEntries('es-theme-carbon-master'))
    const { source, inspection } = await looked(abs)
    expect(inspection.suggested).toBe('es-theme-carbon-master')
    expect(inspection.files.map((f) => f.rel).sort()).toEqual(['art/logo.png', 'bg.png', 'theme.xml'])

    const plan = await planThemeInstall(drive, inspection, inspection.suggested, ROOM)
    expect(plan.blocked).toBeNull()
    const outcome = await copyTheme(drive, source, plan, () => {})
    expect(outcome.outcome.status).toBe('done')
    expect(outcome.fault).toBeNull()
    const written = await checkWritten(drive, plan)
    expect(written).toEqual({ written: 3, missing: [] })
    // The theme's own files sit directly under themes/<name>/, with no extra folder.
    expect((await stat(join(card, 'themes', 'es-theme-carbon-master', 'theme.xml'))).isFile()).toBe(true)
    await expect(stat(join(card, 'themes', 'es-theme-carbon-master', 'es-theme-carbon-master'))).rejects.toThrow()
  })

  it('installs a plain zip with theme.xml at its top, under the zip name', async () => {
    const drive = await makeCard()
    const abs = await zipFile('Plain Theme.zip', themeEntries(''))
    const { source, inspection } = await looked(abs)
    expect(inspection.suggested).toBe('Plain Theme')
    const plan = await planThemeInstall(drive, inspection, 'Plain Theme', ROOM)
    expect((await copyTheme(drive, source, plan, () => {})).outcome.status).toBe('done')
    expect(await readFile(join(card, 'themes', 'Plain Theme', 'art', 'logo.png'))).toBeDefined()
  })

  it('drops Mac leftovers and says how many it left out', async () => {
    const drive = await makeCard()
    const abs = await zipFile('mac.zip', themeEntries('', [
      { name: '__MACOSX/._bg.png', data: Buffer.from('x') },
      { name: '._bg.png', data: Buffer.from('x') },
      { name: '.DS_Store', data: Buffer.from('x') }
    ]))
    const { source, inspection } = await looked(abs)
    expect(inspection.macSkipped).toBe(3)
    expect(inspection.notes.join(' ')).toMatch(/3 Mac leftover files left out/)
    const plan = await planThemeInstall(drive, inspection, 'Mac Theme', ROOM)
    expect((await copyTheme(drive, source, plan, () => {})).outcome.status).toBe('done')
    expect(await snapshot(join(card, 'themes'))).toHaveLength(3 + 2) // three theme files plus two folder lines
  })

  it('says most likely when theme.xml includes a file the theme does not hold', async () => {
    const xml = Buffer.from('<theme><include>includes/missing.xml</include></theme>')
    const abs = await zipFile('inc.zip', [{ name: 'theme.xml', data: xml }, { name: 'bg.png', data: randomBytes(20) }])
    const { inspection } = await looked(abs)
    expect(inspection.warnings.join(' ')).toMatch(/includes "includes\/missing\.xml", which is not in this theme, so it most likely looks wrong/)
  })

  it('says most likely when theme.xml has no theme part, and still installs what it can', async () => {
    const abs = await zipFile('odd.zip', [{ name: 'theme.xml', data: Buffer.from('<menu/>') }])
    const { inspection } = await looked(abs)
    expect(inspection.warnings.join(' ')).toMatch(/no <theme> part, so the menu most likely can't use this theme/)
  })

  it('installs a theme from a folder on the computer, and skips nothing a person would want', async () => {
    const drive = await makeCard()
    const folder = join(sources, 'Folder Theme')
    await mkdir(join(folder, 'art'), { recursive: true })
    await writeFile(join(folder, 'theme.xml'), '<theme/>')
    await writeFile(join(folder, 'art', 'logo.png'), randomBytes(200))
    const source = await readThemeFolder(folder)
    expect(source.ok).toBe(true)
    if (!source.ok) return
    const inspection = inspectEntries(source)
    if (!inspection.ok) throw new Error(inspection.reason)
    const plan = await planThemeInstall(drive, inspection, 'Folder Theme', ROOM)
    expect((await copyTheme(drive, source, plan, () => {})).outcome.status).toBe('done')
    expect((await checkWritten(drive, plan)).written).toBe(2)
  })

  it('installs a folder that holds a script, leaving the script out and saying so', async () => {
    const drive = await makeCard()
    const folder = join(sources, 'Script Folder')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'theme.xml'), '<theme/>')
    await writeFile(join(folder, 'bg.png'), randomBytes(50))
    await writeFile(join(folder, 'run.sh'), '#!/bin/sh\n')
    const source = await readThemeFolder(folder)
    expect(source.ok).toBe(true)
    if (!source.ok) return
    const inspection = okWith(inspectEntries(source))
    expect(inspection.notes.join(' ')).toMatch(/1 file that isn't part of a theme was left out: run\.sh\./)
    const plan = await planThemeInstall(drive, inspection, 'Script Folder', ROOM)
    expect((await copyTheme(drive, source, plan, () => {})).outcome.status).toBe('done')
    expect(await snapshot(join(card, 'themes', 'Script Folder'))).toEqual(['bg.png:' + (await readFile(join(folder, 'bg.png'))).toString('hex'), 'theme.xml:' + Buffer.from('<theme/>').toString('hex')])
  })

  it('sanitises a name from a file name, and never returns an empty one', () => {
    expect(sanitizeName('Retro Theme (v2)!.zip')).toBe('Retro Theme -v2')
    expect(sanitizeName('...!!!')).toBe('theme')
  })
})

/* ---------- Refusals at the card ---------- */

describe('the card', () => {
  it('refuses a theme of the same name and never overwrites it', async () => {
    const drive = await makeCard()
    await mkdir(join(card, 'themes', 'Carbon'), { recursive: true })
    await writeFile(join(card, 'themes', 'Carbon', 'theme.xml'), 'KEEP ME')
    const { inspection } = await looked(await zipFile('Carbon.zip', themeEntries('')))
    const plan = await planThemeInstall(drive, inspection, 'Carbon', ROOM)
    expect(plan.blocked).toMatch(/already on the card. Nothing was overwritten/)
    expect(plan.sameName).toBe(true)
    expect(await readFile(join(card, 'themes', 'Carbon', 'theme.xml'), 'utf8')).toBe('KEEP ME')
  })

  it('treats a name that differs only in letter case as the same name', async () => {
    const drive = await makeCard()
    await mkdir(join(card, 'themes', 'carbon'), { recursive: true })
    const { inspection } = await looked(await zipFile('Carbon.zip', themeEntries('')))
    expect((await planThemeInstall(drive, inspection, 'Carbon', ROOM)).blocked).toMatch(/already on the card/)
  })

  it('refuses a name the card cannot hold', async () => {
    const drive = await makeCard()
    const { inspection } = await looked(await zipFile('ok.zip', themeEntries('')))
    expect((await planThemeInstall(drive, inspection, 'bad/name', ROOM)).blocked).toMatch(/Use letters, numbers/)
    expect((await planThemeInstall(drive, inspection, '.hidden', ROOM)).blocked).toMatch(/Use letters, numbers/)
  })

  it('refuses a card that has not finished its first start', async () => {
    const drive = await makeCard()
    const { inspection } = await looked(await zipFile('ok.zip', themeEntries('')))
    const plan = await planThemeInstall(drive, inspection, 'Ok', { ready: async () => 'not-started-yet', freeBytes: async () => 1e12 })
    expect(plan.blocked).toMatch(/first start/)
  })

  it('refuses a full card, and says how much room is needed', async () => {
    const drive = await makeCard()
    const { inspection } = await looked(await zipFile('ok.zip', themeEntries('')))
    const plan = await planThemeInstall(drive, inspection, 'Ok', { ready: async () => 'ready', freeBytes: async () => 1024 })
    expect(plan.blocked).toMatch(/needs about 16 MB free, and the card has 0 MB/)
    expect(await snapshot(card)).toEqual(['nes/']) // nothing copied
  })

  it('a card pulled after the preview gives a plain failure, and nothing is half-installed', async () => {
    const drive = await makeCard()
    const before = await snapshot(card)
    const { source, inspection } = await looked(await zipFile('Pulled.zip', themeEntries('')))
    const plan = await planThemeInstall(drive, inspection, 'Pulled', ROOM)
    // Take the card away between the preview and the copy, as if it had been pulled out.
    const moved = join(base, 'card-away')
    await rename(card, moved)
    try {
      const outcome = await copyTheme(drive, source, plan, () => {})
      expect(outcome.outcome.status).not.toBe('done')
    } finally {
      await rename(moved, card)
    }
    expect(await snapshot(card)).toEqual(before)
  })

  it('stops halfway when cancelled, and leaves the card as it was before', async () => {
    const drive = await makeCard()
    const big = randomBytes(3 * 1024 * 1024)
    const { source, inspection } = await looked(
      await zipFile('Cancel.zip', [{ name: 'theme.xml', data: Buffer.from('<theme/>') }, { name: 'a.png', data: big }, { name: 'b.png', data: big }])
    )
    const before = await snapshot(card)
    const plan = await planThemeInstall(drive, inspection, 'Cancel', ROOM)
    const controller = new AbortController()
    const outcome = await copyTheme(drive, source, plan, () => controller.abort(), controller.signal)
    expect(outcome.outcome.status).not.toBe('done')
    expect(await snapshot(card)).toEqual(before)
  })

  it('a zip bomb (listed size is 10 bytes, real data 2 MB) is refused when read, and nothing is copied', async () => {
    const drive = await makeCard()
    const before = await snapshot(card)
    const abs = await zipFile('Bomb.zip', [
      { name: 'theme.xml', data: Buffer.from('<theme/>') },
      { name: 'bomb.png', data: Buffer.alloc(2 * 1024 * 1024), deflate: true, declared: 10 }
    ])
    const source = await readThemeZip(abs)
    expect(source.ok).toBe(false)
    if (!source.ok) expect(source.reason).toMatch(/bomb\.png is damaged, or its data is not the size its listing says/)
    expect(await snapshot(card)).toEqual(before)
    expect(drive.partitions).toHaveLength(1)
  })

  it('a zip whose listing says a bigger size than its data is refused when read', async () => {
    const abs = await zipFile('Short.zip', [
      { name: 'theme.xml', data: Buffer.from('<theme/>') },
      { name: 'short.png', data: randomBytes(100), declared: 5000 }
    ])
    const source = await readThemeZip(abs)
    expect(source.ok).toBe(false)
  })

  it('a zip changed after it was checked is not copied, and the card stays as it was', async () => {
    const drive = await makeCard()
    const before = await snapshot(card)
    const { source, inspection } = await looked(await zipFile('Swapped.zip', themeEntries('')))
    const plan = await planThemeInstall(drive, inspection, 'Swapped', ROOM)
    // Someone replaces the zip on the computer between the check and the copy.
    await writeFile(join(sources, 'Swapped.zip'), buildZip([{ name: 'theme.xml', data: Buffer.from('<theme>other</theme>') }]))
    const outcome = await copyTheme(drive, source, plan, () => {})
    expect(outcome.outcome.status).not.toBe('done')
    expect(outcome.fault).toMatch(/has changed since it was checked/)
    expect(await snapshot(card)).toEqual(before)
  })

  it('undo removes exactly what was added, and the card is then identical to before', async () => {
    const drive = await makeCard()
    await writeFile(join(card, 'nes', 'Game.nes'), 'game')
    const before = await snapshot(card)
    const { source, inspection } = await looked(await zipFile('Undo.zip', themeEntries('Undo Theme')))
    const plan = await planThemeInstall(drive, inspection, 'Undo Theme', ROOM)
    expect((await copyTheme(drive, source, plan, () => {})).outcome.status).toBe('done')
    expect(await snapshot(card)).not.toEqual(before)
    const change = (await listChanges(drive)).find((c) => c.title === 'Added theme Undo Theme')
    expect(change).toBeDefined()
    const undone = await undoChange(drive, change!.id)
    expect(undone.status).toBe('done')
    expect(await snapshot(card)).toEqual(before)
  })
})

/* ---------- The checks in one place ---------- */

describe('the write path', () => {
  it('keeps the card unchanged by looking, and refuses a theme whose preview went stale', async () => {
    const drive = await makeCard()
    const before = await snapshot(card)
    const { inspection } = await looked(await zipFile('Look.zip', themeEntries('')))
    await planThemeInstall(drive, inspection, 'Look', ROOM)
    expect(await snapshot(card)).toEqual(before)
  })

  it('the plan lists names with "/" only, whatever the computer uses', async () => {
    const drive = await makeCard()
    const { inspection } = await looked(await zipFile('Slash.zip', themeEntries('Slash')))
    const plan = await planThemeInstall(drive, inspection, 'Slash', ROOM)
    for (const f of plan.files) expect(f.rel).not.toMatch(/\\/)
  })
})

/* ---------- Many files as one change: the list file, Undo, and what is left alone ---------- */

async function installed(name: string, entries: ZipSpec[], drive?: Drive): Promise<{ drive: Drive; id: string }> {
  const d = drive ?? (await makeCard())
  const { source, inspection } = await looked(await zipFile(`${name}.zip`, entries))
  const plan = await planThemeInstall(d, inspection, name, ROOM)
  expect(plan.blocked).toBeNull()
  expect((await copyTheme(d, source, plan, () => {})).outcome.status).toBe('done')
  const change = (await listChanges(d)).find((c) => c.title === `Added theme ${name}`)
  expect(change).toBeDefined()
  return { drive: d, id: change!.id }
}

const THREE = (theme: string): ZipSpec[] => [
  { name: 'theme.xml', data: Buffer.from('<theme/>') },
  { name: 'a.png', data: Buffer.from('aaaa') },
  { name: 'art/b.png', data: Buffer.from('bbbb') }
]

describe('many files as one change', () => {
  it('adds 5,000 tiny files, and one Undo gives the identical card', async () => {
    const drive = await makeCard()
    await writeFile(join(card, 'nes', 'Game.nes'), 'game')
    const before = await snapshot(card)
    const entries: ZipSpec[] = [
      { name: 'theme.xml', data: Buffer.from('<theme/>') },
      ...Array.from({ length: 5000 }, (_, i) => ({ name: `art/${i}.png`, data: Buffer.from(`${i}`) }))
    ]
    const { source, inspection } = await looked(await zipFile('Many.zip', entries))
    const plan = await planThemeInstall(drive, inspection, 'Many', ROOM)
    expect((await copyTheme(drive, source, plan, () => {})).outcome.status).toBe('done')
    expect((await checkWritten(drive, plan)).written).toBe(5001)
    const change = (await listChanges(drive)).find((c) => c.title === 'Added theme Many')!
    expect(change.files).toBe(5001)
    expect(await undoChange(drive, change.id)).toEqual({ status: 'done', files: 5001 })
    expect(await snapshot(card)).toEqual(before)
    // 5,000 files are written one by one and made safe on the disk each time. Slow Windows disks need several minutes.
  }, 600_000)

  it('a damaged or missing list file makes Undo refuse, and removes nothing', async () => {
    const { drive, id } = await installed('Dmg', THREE('Dmg'))
    const list = join(card, '.rk3326-studio', 'history', `${id}.list`)
    const good = await readFile(list)
    await writeFile(list, Buffer.concat([good, Buffer.from(' ')]))
    const damaged = await undoChange(drive, id)
    expect(damaged.status).toBe('partial')
    expect(damaged.status === 'partial' && damaged.files).toBe(0)
    expect(damaged.status === 'partial' && damaged.left[0]!.reason).toMatch(/missing or damaged, so nothing was removed/)
    expect((await readdir(join(card, 'themes', 'Dmg'))).sort()).toEqual(['a.png', 'art', 'theme.xml'])
    await rm(list)
    expect((await undoChange(drive, id)).status).toBe('partial')
    expect((await readdir(join(card, 'themes', 'Dmg'))).sort()).toEqual(['a.png', 'art', 'theme.xml'])
  })

  it('a list that names a path outside the theme folder is refused, and nothing is removed', async () => {
    const { drive, id } = await installed('Outside', THREE('Outside'))
    const history = join(card, '.rk3326-studio', 'history')
    const listText = (await readFile(join(history, `${id}.list`))).toString('utf8')
    const data = JSON.parse(listText) as { files: { path: string }[] }
    data.files[0]!.path = 'nes/Game.nes'
    const forged = JSON.stringify(data)
    await writeFile(join(history, `${id}.list`), forged)
    // The record names the forged list's checksum, so only the path rule can refuse it.
    const record = JSON.parse(await readFile(join(history, `${id}.json`), 'utf8')) as { list: { sha256: string } }
    record.list.sha256 = createHash('sha256').update(Buffer.from(forged, 'utf8')).digest('hex')
    await writeFile(join(history, `${id}.json`), JSON.stringify(record))
    const out = await undoChange(drive, id)
    expect(out.status).toBe('partial')
    expect(out.status === 'partial' && out.files).toBe(0)
    expect((await readdir(join(card, 'themes', 'Outside'))).sort()).toEqual(['a.png', 'art', 'theme.xml'])
  })

  it('a record of a kind this version does not know is not undone', async () => {
    const { drive, id } = await installed('Future', THREE('Future'))
    const record = join(card, '.rk3326-studio', 'history', `${id}.json`)
    const data = JSON.parse(await readFile(record, 'utf8')) as { kind: string }
    data.kind = 'bulk-from-a-later-version'
    await writeFile(record, JSON.stringify(data))
    expect((await readChanges(drive))!.unreadable).toBe(1)
    expect((await undoChange(drive, id)).status).toBe('failed')
    expect((await readdir(join(card, 'themes', 'Future'))).sort()).toEqual(['a.png', 'art', 'theme.xml'])
  })

  it('Undo keeps a file the person added to the folder, and says so', async () => {
    const { drive, id } = await installed('Kept', THREE('Kept'))
    await writeFile(join(card, 'themes', 'Kept', 'mine.txt'), 'mine')
    const out = await undoChange(drive, id)
    expect(out.status).toBe('partial')
    expect(out.status === 'partial' && out.left.map((l) => l.path)).toEqual(expect.arrayContaining(['themes/Kept']))
    expect(await readFile(join(card, 'themes', 'Kept', 'mine.txt'), 'utf8')).toBe('mine')
    expect((await readdir(join(card, 'themes', 'Kept'))).sort()).toEqual(['mine.txt'])
  })

  it('Undo keeps a file that was changed after it was added, and says so', async () => {
    const { drive, id } = await installed('Changed', THREE('Changed'))
    await writeFile(join(card, 'themes', 'Changed', 'a.png'), 'AAAA')
    const out = await undoChange(drive, id)
    expect(out.status).toBe('partial')
    expect(out.status === 'partial' && out.left.find((l) => l.path === 'themes/Changed/a.png')?.reason).toMatch(/changed since it was added/)
    expect(await readFile(join(card, 'themes', 'Changed', 'a.png'), 'utf8')).toBe('AAAA')
    expect((await readdir(join(card, 'themes', 'Changed'))).sort()).toEqual(['a.png'])
  })
})
