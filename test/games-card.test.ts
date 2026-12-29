import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { bringOver, planBring, saveToComputer, type BringSource } from '../src/core/bring-over'
import { EASYROMS_NOTE, gamesCardVerdict, gamesCardRef, matchesGamesCard } from '../src/core/games-card'
import type { Drive, Partition } from '../src/core/types'

const GB = 1_000_000_000
const WIN = process.platform === 'win32'

let root: string
let seq = 0

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-games-'))
  seq = 0
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

// ---- Fixtures ----

async function folder(): Promise<string> {
  const dir = join(root, `part${seq++}`)
  await mkdir(dir, { recursive: true })
  return dir
}

async function put(base: string, rel: string, content: string | Buffer, mtimeSec = 1_600_000_000): Promise<void> {
  const abs = join(base, ...rel.split('/'))
  await mkdir(join(abs, '..'), { recursive: true })
  await writeFile(abs, content)
  await utimes(abs, mtimeSec, mtimeSec)
}

/** A card with one partition, as a games card has it. */
function gamesDrive(id: string, mountPath: string | null, opts: { label?: string | null; fs?: string | null; size?: number; partSize?: number; system?: boolean; removable?: boolean | null; bus?: string | null } = {}): Drive {
  const size = opts.size ?? 8 * GB
  return {
    id,
    name: `Card ${id}`,
    size,
    bus: opts.bus === undefined ? 'usb' : opts.bus,
    removable: opts.removable === undefined ? true : opts.removable,
    system: opts.system ?? false,
    partitions: [{ label: opts.label === undefined ? 'ROMS2' : opts.label, filesystem: opts.fs === undefined ? 'exFAT' : opts.fs, size: opts.partSize ?? size - 16_000_000, mountPath }]
  }
}

/** The old card: a start-up partition and a games partition, with saves, BIOS files and things that must not come over. */
async function makeOld(id = 'old-card'): Promise<{ drive: Drive; games: string }> {
  const base = await folder()
  const boot = join(base, 'BOOT')
  const games = join(base, 'EASYROMS')
  await mkdir(boot, { recursive: true })
  await put(boot, 'config.ini', 'x=1\n')
  await put(games, 'gba/Alpha (USA).zip', 'alpha rom')
  await put(games, 'gba/Alpha (USA).srm', 'alpha save')
  await put(games, 'gba/Beta (USA).zip', 'beta rom')
  await put(games, 'gba/gamelist.xml', '<gameList/>')
  await put(games, 'bios/gba_bios.bin', 'bios bytes')
  await put(games, 'psx/Glass (Disc 1).cue', 'FILE x')
  await put(games, 'ports/Other/data.txt', 'port data')
  await put(games, 'ports/PortMaster/pm.sh', 'portmaster')
  await put(games, 'themes/old-theme/theme.xml', 'theme')
  await put(games, 'tools/tool.sh', 'tool')
  await put(games, 'backup/arkosbackup.tar.gz', 'settings with a wifi password')
  await put(games, '.rk3326-studio/history/20260101-000000-aaaaaa.json', '{}')
  const drive: Drive = {
    id,
    name: 'Old card',
    size: 32 * GB,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [
      { label: 'BOOT', filesystem: 'FAT32', size: 256_000_000, mountPath: boot },
      { label: 'EASYROMS', filesystem: 'exFAT', size: 9 * GB, mountPath: games }
    ]
  }
  return { drive, games }
}

/** Every file and folder under a folder: relative path, size and modified time. Shows a folder was not changed. */
async function listing(base: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (rel: string[]): Promise<void> => {
    for (const entry of (await readdir(join(base, ...rel), { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const child = [...rel, entry.name]
      const info = await lstat(join(base, ...child))
      out.push(`${child.join('/')}|${info.isDirectory() ? 'd' : info.size}|${Math.round(info.mtimeMs)}`)
      if (info.isDirectory()) await walk(child)
    }
  }
  await walk([])
  return out
}

async function sha(abs: string): Promise<string> {
  return createHash('sha256').update(await readFile(abs)).digest('hex')
}

async function exists(abs: string): Promise<boolean> {
  return (await lstat(abs).catch(() => null)) !== null
}

const OLD_SHAPE = (drive: Drive) => ({ size: drive.size, partitions: drive.partitions })

// ---- gamesCardVerdict ----

describe('gamesCardVerdict', () => {
  it('accepts an empty exFAT card with one partition', async () => {
    const dir = await folder()
    const verdict = await gamesCardVerdict(gamesDrive('g', dir), { size: 32 * GB, partitions: [] }, null)
    expect(verdict).toEqual({ ok: true, notes: [] })
  })

  it('accepts a games card that already holds games', async () => {
    const dir = await folder()
    await put(dir, 'gba/Keep (USA).zip', 'keep')
    const verdict = await gamesCardVerdict(gamesDrive('g', dir), { size: 32 * GB, partitions: [] }, null)
    expect(verdict.ok).toBe(true)
  })

  it('adds a note, and still accepts, when the card is named EASYROMS in any case', async () => {
    for (const label of ['EASYROMS', 'easyroms', 'EasyRoms']) {
      const dir = await folder()
      const verdict = await gamesCardVerdict(gamesDrive('g', dir, { label }), { size: 32 * GB, partitions: [] }, null)
      expect(verdict).toEqual({ ok: true, notes: [EASYROMS_NOTE] })
    }
    expect(EASYROMS_NOTE).toMatch(/ROMS2/)
  })

  it('gives no note for another name', async () => {
    const dir = await folder()
    const verdict = await gamesCardVerdict(gamesDrive('g', dir, { label: 'GAMES' }), { size: 32 * GB, partitions: [] }, null)
    expect(verdict).toEqual({ ok: true, notes: [] })
  })

  it('refuses the old card by its size and layout', async () => {
    const old = await makeOld()
    const verdict = await gamesCardVerdict(old.drive, OLD_SHAPE(old.drive), null)
    expect(verdict).toMatchObject({ ok: false, reason: 'old-card' })
  })

  it('refuses a card with the old card as its drive id but a different size, and does not refuse by id alone', async () => {
    const old = await makeOld('shared-id')
    const dir = await folder()
    const other = gamesDrive('shared-id', dir, { size: 16 * GB })
    expect(await gamesCardVerdict(other, OLD_SHAPE(old.drive), null)).toEqual({ ok: true, notes: [] })
  })

  it('refuses a different drive id with the same size and layout as the old card', async () => {
    const old = await makeOld('old-card')
    const dir = await folder()
    const twin: Drive = { ...old.drive, id: 'another-id', partitions: [{ label: 'BOOT', filesystem: 'FAT32', size: 256_000_000, mountPath: dir }, { label: 'EASYROMS', filesystem: 'exFAT', size: 9 * GB, mountPath: dir }] }
    expect(await gamesCardVerdict(twin, OLD_SHAPE(old.drive), null)).toMatchObject({ ok: false, reason: 'old-card' })
  })

  it('refuses a system card by its start-up partition', async () => {
    const dir = await folder()
    const drive = gamesDrive('sys', dir, { label: 'BOOT', fs: 'FAT32' })
    expect(await gamesCardVerdict(drive, { size: 32 * GB, partitions: [] }, null)).toMatchObject({ ok: false, reason: 'system-card' })
  })

  it('refuses a card with start-up files at its top, even when labelled otherwise', async () => {
    for (const file of ['boot.ini', 'rk3326-r36s.dtb', 'R36H.DTB']) {
      const dir = await folder()
      await put(dir, file, 'start-up bytes')
      const verdict = await gamesCardVerdict(gamesDrive('sys', dir), { size: 32 * GB, partitions: [] }, null)
      expect(verdict, file).toMatchObject({ ok: false, reason: 'system-card' })
    }
  })

  it('refuses a card with more than one partition, and says how many', async () => {
    const dir = await folder()
    const drive = gamesDrive('two', dir)
    drive.partitions.push({ label: 'EXTRA', filesystem: 'exFAT', size: 2 * GB, mountPath: dir })
    const verdict = await gamesCardVerdict(drive, { size: 32 * GB, partitions: [] }, null)
    expect(verdict).toMatchObject({ ok: false, reason: 'partitions' })
    if (!verdict.ok) expect(verdict.text).toContain('2 partitions')
  })

  it('refuses a card with no partition', async () => {
    const drive = gamesDrive('none', null)
    drive.partitions = []
    expect(await gamesCardVerdict(drive, { size: 32 * GB, partitions: [] }, null)).toMatchObject({ ok: false, reason: 'partitions' })
  })

  it('refuses a card whose partition is not open on this computer', async () => {
    const verdict = await gamesCardVerdict(gamesDrive('g', null), { size: 32 * GB, partitions: [] }, null)
    expect(verdict).toMatchObject({ ok: false, reason: 'unreadable' })
  })

  it('says the format, not "unreadable", for a known non-exFAT card whose part is not open here', async () => {
    const verdict = await gamesCardVerdict(gamesDrive('g', null, { fs: 'FAT32' }), { size: 32 * GB, partitions: [] }, null)
    expect(verdict).toMatchObject({ ok: false, reason: 'format' })
    if (!verdict.ok) expect(verdict.text).toContain('FAT32')
  })

  it('refuses any format other than exFAT, and says which one', async () => {
    for (const fs of ['FAT32', 'ext4', 'NTFS', null]) {
      const dir = await folder()
      const verdict = await gamesCardVerdict(gamesDrive('g', dir, { fs }), { size: 32 * GB, partitions: [] }, null)
      expect(verdict, String(fs)).toMatchObject({ ok: false, reason: 'format' })
    }
    const dir = await folder()
    const verdict = await gamesCardVerdict(gamesDrive('g', dir, { fs: 'FAT32' }), { size: 32 * GB, partitions: [] }, null)
    if (!verdict.ok) expect(verdict.text).toContain('FAT32')
  })

  it('refuses the computer’s own drive, a drive that is not removable, and a drive on another bus', async () => {
    const dir = await folder()
    const old = { size: 32 * GB, partitions: [] }
    expect(await gamesCardVerdict(gamesDrive('g', dir, { system: true }), old, null)).toMatchObject({ ok: false, reason: 'not-allowed' })
    expect(await gamesCardVerdict(gamesDrive('g', dir, { removable: false }), old, null)).toMatchObject({ ok: false, reason: 'not-allowed' })
    expect(await gamesCardVerdict(gamesDrive('g', dir, { bus: 'sata' }), old, null)).toMatchObject({ ok: false, reason: 'not-allowed' })
  })

  it('refuses the card this flow wrote, by its size and layout', async () => {
    const dir = await folder()
    const partitions = [
      { label: 'BOOT', filesystem: 'FAT32', size: 256_000_000, mountPath: dir },
      { label: 'EASYROMS', filesystem: 'exFAT', size: 7 * GB, mountPath: dir }
    ]
    const system: Drive = { id: 'w', name: 'System card', size: 8 * GB, bus: 'usb', removable: true, system: false, partitions }
    const written = { size: 8 * GB, partitions: partitions.map((p) => ({ ...p, mountPath: null })) }
    expect(await gamesCardVerdict(system, { size: 32 * GB, partitions: [] }, written)).toMatchObject({ ok: false, reason: 'written-card' })
  })

  it('accepts an unwritten single-partition card of the same size as the written system card', async () => {
    // Two new cards of the same size: the written system card has a start-up partition, so the other is never refused for its size.
    const dir = await folder()
    const written = { size: 8 * GB, partitions: [{ label: 'BOOT', filesystem: 'FAT32', size: 256_000_000, mountPath: null }, { label: 'EASYROMS', filesystem: 'ext4', size: 7 * GB, mountPath: null }] }
    expect(await gamesCardVerdict(gamesDrive('g', dir), { size: 32 * GB, partitions: [] }, written)).toEqual({ ok: true, notes: [] })
  })

  it('accepts the second of two identical new cards, even when the system card was saved as it looked before or during the write', async () => {
    const dir = await folder()
    const card = gamesDrive('g', dir)
    const before = { size: card.size, partitions: card.partitions.map((p) => ({ ...p, mountPath: null })) }
    const halfRead = { size: card.size, partitions: [] }
    const unknownSizes = { size: card.size, partitions: [{ label: null, filesystem: null, size: null, mountPath: null }] }
    for (const written of [before, halfRead, unknownSizes]) {
      expect(await gamesCardVerdict(card, { size: 32 * GB, partitions: [] }, written)).toEqual({ ok: true, notes: [] })
    }
  })

  it('refuses the written system card itself, which has two partitions', async () => {
    const boot = await folder()
    const games = await folder()
    const system: Drive = {
      id: 'sys',
      name: 'System card',
      size: 8 * GB,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [
        { label: 'BOOT', filesystem: 'FAT32', size: 256_000_000, mountPath: boot },
        { label: 'EASYROMS', filesystem: 'exFAT', size: 7 * GB, mountPath: games }
      ]
    }
    const verdict = await gamesCardVerdict(system, { size: 32 * GB, partitions: [] }, null)
    expect(verdict).toMatchObject({ ok: false, reason: 'partitions' })
  })

  it('never throws, even when the folder cannot be listed', async () => {
    const verdict = await gamesCardVerdict(gamesDrive('g', join(root, 'does-not-exist')), { size: 32 * GB, partitions: [] }, null)
    expect(verdict).toMatchObject({ ok: false, reason: 'unreadable' })
  })
})

describe('matchesGamesCard', () => {
  it('matches by size, layout and labels, not by drive id', async () => {
    const dir = await folder()
    const saved = gamesCardRef(gamesDrive('first-id', dir))
    expect(matchesGamesCard(saved, gamesDrive('second-id', dir))).toBe(true)
    expect(matchesGamesCard(saved, gamesDrive('second-id', dir, { size: 16 * GB }))).toBe(false)
    expect(matchesGamesCard(saved, gamesDrive('second-id', dir, { label: 'OTHER' }))).toBe(false)
  })

  it('never keeps a path in the saved card', async () => {
    const dir = await folder()
    const saved = gamesCardRef(gamesDrive('g', dir))
    expect(saved.partitions.every((p: Partition) => p.mountPath === null)).toBe(true)
  })
})

// ---- bringOver to a games card ----

describe('bringOver to a games card', () => {
  it('copies the games, saves and BIOS files to an empty exFAT card, checks every file, and leaves out the old system’s own files', async () => {
    const old = await makeOld()
    const target = await folder()
    const drive = gamesDrive('games', target)
    const source: BringSource = { kind: 'drive', drive: old.drive }
    const games = { old: OLD_SHAPE(old.drive), written: null }
    const outcome = await bringOver(source, drive, { games })
    expect(outcome.status).toBe('done')
    for (const rel of ['gba/Alpha (USA).zip', 'gba/Alpha (USA).srm', 'gba/Beta (USA).zip', 'gba/gamelist.xml', 'bios/gba_bios.bin', 'psx/Glass (Disc 1).cue', 'ports/Other/data.txt']) {
      expect(await sha(join(target, ...rel.split('/'))), rel).toBe(await sha(join(old.games, ...rel.split('/'))))
    }
    expect(await exists(join(target, 'themes'))).toBe(false)
    expect(await exists(join(target, 'tools'))).toBe(false)
    expect(await exists(join(target, 'ports', 'PortMaster'))).toBe(false)
    expect(await exists(join(target, 'backup'))).toBe(false)
    expect(await exists(join(target, '.rk3326-studio', 'history', '20260101-000000-aaaaaa.json'))).toBe(false)
  })

  it('leaves a card that already holds games with every file it had, and reports a difference without replacing it', async () => {
    const old = await makeOld()
    const target = await folder()
    await put(target, 'gba/Alpha (USA).zip', 'a different file on the games card')
    await put(target, 'gba/Keep (USA).zip', 'kept')
    const keepBefore = await sha(join(target, 'gba', 'Keep (USA).zip'))
    const outcome = await bringOver({ kind: 'drive', drive: old.drive }, gamesDrive('games', target), { games: { old: OLD_SHAPE(old.drive), written: null } })
    expect(outcome.status).toBe('done')
    if (outcome.status === 'done') expect(outcome.problems.join('\n')).toContain('Alpha (USA).zip')
    expect(await readFile(join(target, 'gba', 'Alpha (USA).zip'), 'utf8')).toBe('a different file on the games card')
    expect(await sha(join(target, 'gba', 'Keep (USA).zip'))).toBe(keepBefore)
  })

  it('refuses a system card as the games target, with a plain reason, and writes nothing', async () => {
    const old = await makeOld()
    const sysBoot = await folder()
    const sysGames = await folder()
    await put(sysBoot, 'boot.ini', 'load mmc')
    const system: Drive = {
      id: 'sys',
      name: 'System card',
      size: 8 * GB,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [
        { label: 'BOOT', filesystem: 'FAT32', size: 256_000_000, mountPath: sysBoot },
        { label: 'EASYROMS', filesystem: 'exFAT', size: 7 * GB, mountPath: sysGames }
      ]
    }
    const beforeGames = await listing(sysGames)
    const beforeBoot = await listing(sysBoot)
    const outcome = await bringOver({ kind: 'drive', drive: old.drive }, system, { games: { old: OLD_SHAPE(old.drive), written: null } })
    expect(outcome).toMatchObject({ status: 'failed', copied: 0 })
    expect(await listing(sysGames)).toEqual(beforeGames)
    expect(await listing(sysBoot)).toEqual(beforeBoot)
  })

  it('refuses each other kind of card with nothing written: the old card, a non-exFAT card, a computer drive', async () => {
    const old = await makeOld()
    const cases: { name: string; drive: Drive }[] = [
      { name: 'the old card', drive: old.drive },
      { name: 'a FAT32 card', drive: gamesDrive('fat', await folder(), { fs: 'FAT32' }) },
      { name: 'the computer’s drive', drive: gamesDrive('pc', await folder(), { system: true }) }
    ]
    for (const c of cases) {
      const before = c.drive.partitions[0]?.mountPath ? await listing(c.drive.partitions[0]!.mountPath!) : []
      const plan = await planBring({ kind: 'drive', drive: old.drive }, c.drive, { old: OLD_SHAPE(old.drive), written: null })
      expect(plan.refusal, c.name).not.toBeNull()
      const outcome = await bringOver({ kind: 'drive', drive: old.drive }, c.drive, { games: { old: OLD_SHAPE(old.drive), written: null } })
      expect(outcome.status, c.name).toBe('failed')
      if (c.drive.partitions[0]?.mountPath) expect(await listing(c.drive.partitions[0].mountPath), c.name).toEqual(before)
    }
  })

  it('refuses when the old card has two games partitions and the games card has one', async () => {
    const old = await makeOld()
    const extra = await folder()
    await put(extra, 'gba/Extra.zip', 'extra')
    old.drive.partitions.push({ label: 'EEROMS', filesystem: 'exFAT', size: 2 * GB, mountPath: extra })
    const plan = await planBring({ kind: 'drive', drive: old.drive }, gamesDrive('games', await folder()), { old: OLD_SHAPE(old.drive), written: null })
    expect(plan.refusal).toContain('no matching partition')
  })

  it('checks the card again inside the copy: a games card swapped for a system card after planning is refused and nothing is written', async () => {
    const old = await makeOld()
    const target = await folder()
    const good = gamesDrive('games', target)
    const games = { old: OLD_SHAPE(old.drive), written: null }
    const plan = await planBring({ kind: 'drive', drive: old.drive }, good, games)
    expect(plan.refusal).toBeNull()
    // The card is now a system card with one partition and start-up files at its top. It passes the layout checks,
    // so only the check made again just before the copy can refuse it.
    const swapped = await folder()
    await put(swapped, 'boot.ini', 'load mmc')
    const swappedDrive: Drive = { ...good, partitions: [{ label: 'ROMS2', filesystem: 'exFAT', size: 7 * GB, mountPath: swapped }] }
    const before = await listing(swapped)
    const outcome = await bringOver({ kind: 'drive', drive: old.drive }, swappedDrive, { games })
    expect(outcome).toMatchObject({ status: 'failed', copied: 0 })
    expect(await listing(swapped)).toEqual(before)
    expect(await exists(join(swapped, 'gba'))).toBe(false)
  })

  it('a card removed during the copy stops the copy; the same card put back and run again finishes it, with nothing copied twice', async () => {
    const old = await makeOld()
    const target = await folder()
    const drive = gamesDrive('games', target)
    const games = { old: OLD_SHAPE(old.drive), written: null }
    let removed = false
    const first = await bringOver({ kind: 'drive', drive: old.drive }, drive, {
      games,
      onProgress: () => {
        // The first report comes before any file is placed, so the card goes away before the copy starts.
        if (!removed) {
          removed = true
          rmSync(target, { recursive: true, force: true })
        }
      }
    })
    expect(first.status).toBe('failed')
    mkdirSync(target, { recursive: true })
    const second = await bringOver({ kind: 'drive', drive: old.drive }, drive, { games })
    expect(second.status).toBe('done')
    if (second.status === 'done') expect(second.copied).toBeGreaterThan(0)
    await expectComplete(old.games, target)
  })

  it('a stop before anything is copied fails with no partial file, and running it again copies everything', async () => {
    const old = await makeOld()
    const target = await folder()
    const drive = gamesDrive('games', target)
    const games = { old: OLD_SHAPE(old.drive), written: null }
    const controller = new AbortController()
    controller.abort()
    const first = await bringOver({ kind: 'drive', drive: old.drive }, drive, { games, signal: controller.signal })
    expect(first).toMatchObject({ status: 'failed', copied: 0 })
    expect((await listing(target)).some((line) => line.includes('.part'))).toBe(false)
    const second = await bringOver({ kind: 'drive', drive: old.drive }, drive, { games })
    expect(second.status).toBe('done')
    await expectComplete(old.games, target)
  })

  it('a second run after files went missing copies only those files, and counts the rest as already there', async () => {
    const old = await makeOld()
    const target = await folder()
    const drive = gamesDrive('games', target)
    const games = { old: OLD_SHAPE(old.drive), written: null }
    const first = await bringOver({ kind: 'drive', drive: old.drive }, drive, { games })
    expect(first.status).toBe('done')
    // As if the first run had stopped before these two files were placed.
    await rm(join(target, 'gba', 'Beta (USA).zip'))
    await rm(join(target, 'psx', 'Glass (Disc 1).cue'))
    const again = await bringOver({ kind: 'drive', drive: old.drive }, drive, { games })
    expect(again).toMatchObject({ status: 'done', copied: 2 })
    // The game list with the same content is not counted: an identical gamelist.xml is left out of the copy entirely.
    if (again.status === 'done') expect(again.skipped).toBe(first.status === 'done' ? first.copied - 2 - 1 : -1)
    await expectComplete(old.games, target)
  })

  it('a second run with nothing left to copy copies nothing', async () => {
    const old = await makeOld()
    const target = await folder()
    const drive = gamesDrive('games', target)
    const games = { old: OLD_SHAPE(old.drive), written: null }
    await bringOver({ kind: 'drive', drive: old.drive }, drive, { games })
    const again = await bringOver({ kind: 'drive', drive: old.drive }, drive, { games })
    expect(again).toMatchObject({ status: 'done', copied: 0 })
  })

  it('brings from a saved folder to the games card too', async () => {
    const old = await makeOld()
    const target = await folder()
    const drive = gamesDrive('games', target)
    // A saved copy: the old games partition is copied to a folder, then brought from there.
    const saved = await folder()
    const saveOutcome = await saveToComputer(old.drive, saved, {})
    expect(saveOutcome.status).toBe('done')
    const outcome = await bringOver({ kind: 'folder', folder: saved }, drive, { games: { old: OLD_SHAPE(old.drive), written: null } })
    expect(outcome.status).toBe('done')
    await expectComplete(old.games, target)
  })
})

/** Every file the old card's games folder holds that the games card is meant to get has the same SHA-256 on the games card. */
async function expectComplete(from: string, to: string): Promise<void> {
  for (const rel of ['gba/Alpha (USA).zip', 'gba/Alpha (USA).srm', 'gba/Beta (USA).zip', 'bios/gba_bios.bin', 'psx/Glass (Disc 1).cue', 'ports/Other/data.txt']) {
    expect(await sha(join(to, ...rel.split('/'))), rel).toBe(await sha(join(from, ...rel.split('/'))))
  }
}

describe.skipIf(WIN)('games card on a POSIX system', () => {
  it('keeps the same modified time for copied files', async () => {
    const old = await makeOld()
    const target = await folder()
    await bringOver({ kind: 'drive', drive: old.drive }, gamesDrive('games', target), { games: { old: OLD_SHAPE(old.drive), written: null } })
    const info = await lstat(join(target, 'gba', 'Beta (USA).zip'))
    expect(Math.round(info.mtimeMs / 1000)).toBe(1_600_000_000)
  })
})
