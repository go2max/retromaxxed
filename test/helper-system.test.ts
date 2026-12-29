import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { readHelperSystem, parseHelperNote, checkHelperSystemName } from '../src/core/helper-system'
import { identifyKnownSystem, type KnownSystem } from '../src/core/system-name'

const T0 = 1_800_000_000 // a fixed date in seconds, well away from "now"
const OLD = T0 - 3600 // a start-up file written an hour before the note
const NOTE_TIME = T0

/** A games card with a note, and a start-up (BOOT) folder with one file. Paths are built with "/", never join. */
async function makeCard(opts: { note?: string | null; bootTime?: number | null; noBoot?: boolean } = {}) {
  const root = await mkdtemp(`${tmpdir()}/rk3326-helper-`)
  const games = `${root}/games`
  const boot = `${root}/boot`
  await mkdir(`${games}/rk3326-studio`, { recursive: true })
  await mkdir(boot, { recursive: true })
  await writeFile(`${boot}/boot.ini`, 'setenv bootargs "console=tty"\n')
  await utimes(`${boot}/boot.ini`, OLD, OLD)
  if (opts.bootTime !== undefined && opts.bootTime !== null) await utimes(`${boot}/boot.ini`, opts.bootTime, opts.bootTime)
  if (opts.note !== null && opts.note !== undefined) {
    await writeFile(`${games}/rk3326-studio/helper.json`, opts.note)
    await utimes(`${games}/rk3326-studio/helper.json`, NOTE_TIME, NOTE_TIME)
  }
  return { root, games, boot: opts.noBoot ? null : boot }
}

const noteWith = (system: unknown) => JSON.stringify({ format: 1, version: '1', system, time: '2027-01-01T00:00:00Z' })

async function hashTree(dir: string): Promise<string> {
  const h = createHash('sha256')
  const walk = async (d: string): Promise<void> => {
    for (const e of (await readdir(d, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = `${d}/${e.name}`
      h.update(`${p.slice(dir.length)}|`)
      if (e.isDirectory()) await walk(p)
      else h.update(await readFile(p)).update(String((await stat(p)).mtimeMs))
    }
  }
  await walk(dir)
  return h.digest('hex')
}

const TABLE: KnownSystem[] = [
  { id: 'darkosre', name: 'dArkOSRE', markers: [{ kind: 'file', value: 'SELECT MODEL.bat', source: 'https://example.com/x' }] }
]

describe('parseHelperNote', () => {
  it('reads a plain system name', () => {
    expect(parseHelperNote(noteWith('dArkOS 6.0 (Bookworm)'))).toEqual({ state: 'ok', name: 'dArkOS 6.0 (Bookworm)' })
  })
  it('treats damaged or non-object text as bad, never as none', () => {
    expect(parseHelperNote('{"system": "ArkOS"')).toEqual({ state: 'bad', name: null })
    expect(parseHelperNote('[]')).toEqual({ state: 'bad', name: null })
    expect(parseHelperNote('"ArkOS"')).toEqual({ state: 'bad', name: null })
  })
  it('treats a note with no system key (older app) as none', () => {
    expect(parseHelperNote('{"format":1,"installed":true}')).toEqual({ state: 'none', name: null })
    expect(parseHelperNote(null)).toEqual({ state: 'none', name: null })
  })
  it('rejects names with odd characters, markup, slashes, empty text or non-text', () => {
    for (const bad of ['', '   ', '<b>ArkOS</b>', '../../etc/passwd', 'ArkOS\u0000', 'a'.repeat(81), 42, null]) {
      expect(parseHelperNote(noteWith(bad))).toEqual({ state: 'bad', name: null })
    }
  })
  it('checkHelperSystemName keeps the name as written, trimmed', () => {
    expect(checkHelperSystemName('  ArkOS  ')).toBe('ArkOS')
  })
})

describe('readHelperSystem', () => {
  it('is none when there is no note', async () => {
    const c = await makeCard({ note: null })
    expect(await readHelperSystem(c.games, c.boot)).toEqual({ state: 'none', name: null })
  })
  it('is current when the start-up files are older than the note', async () => {
    const c = await makeCard({ note: noteWith('ArkOS 2.0') })
    expect(await readHelperSystem(c.games, c.boot)).toEqual({ state: 'current', name: 'ArkOS 2.0' })
  })
  it('is stale when a start-up file was written after the note (card rewritten)', async () => {
    const c = await makeCard({ note: noteWith('ArkOS 2.0'), bootTime: NOTE_TIME + 60 })
    expect(await readHelperSystem(c.games, c.boot)).toEqual({ state: 'stale', name: null })
  })
  it('is undecided when the dates are within two seconds', async () => {
    const c = await makeCard({ note: noteWith('ArkOS 2.0'), bootTime: NOTE_TIME + 1 })
    expect(await readHelperSystem(c.games, c.boot)).toEqual({ state: 'undecided', name: 'ArkOS 2.0' })
  })
  it('is undecided when there is no start-up partition to date', async () => {
    const c = await makeCard({ note: noteWith('ArkOS 2.0'), noBoot: true })
    expect(await readHelperSystem(c.games, c.boot)).toEqual({ state: 'undecided', name: 'ArkOS 2.0' })
  })
  it('is bad for damaged text, a too-large file, or a folder named like the note', async () => {
    const damaged = await makeCard({ note: '{"system":' })
    expect(await readHelperSystem(damaged.games, damaged.boot)).toEqual({ state: 'bad', name: null })
    const big = await makeCard({ note: '{"system":"ArkOS","pad":"' + 'x'.repeat(70_000) + '"}' })
    expect(await readHelperSystem(big.games, big.boot)).toEqual({ state: 'bad', name: null })
    const folder = await makeCard({ note: null })
    await mkdir(`${folder.games}/rk3326-studio/helper.json`)
    expect(await readHelperSystem(folder.games, folder.boot)).toEqual({ state: 'bad', name: null })
  })
  it('is none for an old note with no system key, even on a new system', async () => {
    const c = await makeCard({ note: '{"format":1,"version":"1","installed":true}', bootTime: NOTE_TIME + 60 })
    expect(await readHelperSystem(c.games, c.boot)).toEqual({ state: 'none', name: null })
  })
  it('changes nothing on the card', async () => {
    const c = await makeCard({ note: noteWith('ArkOS 2.0') })
    const before = await hashTree(c.root)
    await readHelperSystem(c.games, c.boot)
    await readHelperSystem(c.games, null)
    expect(await hashTree(c.root)).toBe(before)
  })
})

describe('the note in the system name', () => {
  const signals = (helper: { state: 'none' | 'bad' | 'stale' | 'current' | 'undecided'; name: string | null } | undefined) => ({
    labels: ['EASYROMS'],
    startUpFiles: ['boot.ini'],
    hasStartUpPartition: true,
    helper
  })
  it('names the system as the handheld said at its last start', () => {
    const r = identifyKnownSystem(signals({ state: 'current', name: 'dArkOS 6.0' }), TABLE)
    expect(r.status).toBe('handheld-said')
    expect(r.system).toBe('dArkOS 6.0')
  })
  it('says most likely when the dates cannot be checked', () => {
    const r = identifyKnownSystem(signals({ state: 'undecided', name: 'dArkOS 6.0' }), TABLE)
    expect(r.status).toBe('most-likely')
    expect(r.evidence.join(' ')).toMatch(/most likely/)
  })
  it('ignores a stale note and says why', () => {
    const r = identifyKnownSystem(signals({ state: 'stale', name: null }), TABLE)
    expect(r.status).toBe('unknown')
    expect(r.evidence.join(' ')).toMatch(/out of date/)
  })
  it('does not name a bad note, and does not show it as fine', () => {
    const r = identifyKnownSystem(signals({ state: 'bad', name: null }), TABLE)
    expect(r.status).not.toBe('handheld-said')
    expect(r.evidence.join(' ')).toMatch(/couldn't be read/)
  })
  it('gives can\'t tell when a fork note (ArkOS) meets its own marker (dArkOSRE)', () => {
    const r = identifyKnownSystem(
      { labels: [], startUpFiles: ['SELECT MODEL.bat'], hasStartUpPartition: true, helper: { state: 'current', name: 'ArkOS 2.0' } },
      TABLE
    )
    expect(r.status).toBe('cant-tell')
    expect(r.system).toBeNull()
    expect(r.candidates).toEqual(['ArkOS 2.0', 'dArkOSRE'])
  })
  it('a blank card with no note is unknown, not a name', () => {
    const r = identifyKnownSystem({ labels: [], startUpFiles: [], hasStartUpPartition: false }, TABLE)
    expect(r.status).toBe('unknown')
    expect(r.system).toBeNull()
  })
  it('keeps the marker answer when there is no note', () => {
    const r = identifyKnownSystem({ ...signals(undefined), startUpFiles: ['SELECT MODEL.bat'] }, TABLE)
    expect(r.status).toBe('most-likely')
    expect(r.system).toBe('dArkOSRE')
  })
})
