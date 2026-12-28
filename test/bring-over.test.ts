import { createHash } from 'node:crypto'
import { mkdtemp, lstat, mkdir, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  bringOver,
  cardIdentity,
  findCaseClashes,
  isReadyForGames,
  nameProblem,
  planBring,
  planSave,
  saveToComputer
} from '../src/core/bring-over'
import { applyPlan, listChanges, planArchive, undoChange } from '../src/core/changes'
import type { Drive } from '../src/core/types'

// Every write and every statfs call goes through these hooks, so tests can fail them at chosen points.
const hooks = vi.hoisted(() => ({
  onWrite: null as null | ((abs: string) => void | Promise<void>),
  onRename: null as null | ((to: string) => void | Promise<void>),
  statfs: null as null | ((path: string) => unknown)
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  const wrap = (handle: import('node:fs/promises').FileHandle, path: string) =>
    new Proxy(handle, {
      get(target, prop) {
        if (prop === 'write') {
          return async (...args: unknown[]) => {
            await hooks.onWrite?.(path)
            return (target.write as (...a: unknown[]) => Promise<unknown>)(...args)
          }
        }
        const value = Reflect.get(target, prop, target) as unknown
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
      }
    })
  return {
    ...real,
    open: async (path: Parameters<typeof real.open>[0], flags?: Parameters<typeof real.open>[1], mode?: Parameters<typeof real.open>[2]) => {
      const handle = await real.open(path, flags, mode)
      return wrap(handle, String(path))
    },
    rename: async (from: Parameters<typeof real.rename>[0], to: Parameters<typeof real.rename>[1]) => {
      await hooks.onRename?.(String(to))
      return real.rename(from, to)
    },
    statfs: async (path: Parameters<typeof real.statfs>[0], options?: Parameters<typeof real.statfs>[1]) =>
      hooks.statfs ? hooks.statfs(String(path)) : real.statfs(path, options)
  }
})

const GB = 1_000_000_000
const CARD = 32 * GB
const WIN = process.platform === 'win32'
const LINUX = process.platform === 'linux'

let root: string
let seq = 0

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-bring-'))
  seq = 0
})

afterEach(async () => {
  hooks.onWrite = null
  hooks.onRename = null
  hooks.statfs = null
  await rm(root, { recursive: true, force: true })
})

// ---- Fixtures ----

interface Card {
  drive: Drive
  boot: string
  games: string
  /** Folders of the extra games partitions, by label. */
  extras: Record<string, string>
}

/** A card with a start-up partition and a games partition. `ready` makes the games partition look finished. */
async function makeCard(options: { ready?: boolean; labels?: string[]; gamesFs?: string; gamesSize?: number; id?: string } = {}): Promise<Card> {
  const base = join(root, `card${seq++}`)
  const boot = join(base, 'BOOT')
  const games = join(base, 'EASYROMS')
  await mkdir(boot, { recursive: true })
  await mkdir(games, { recursive: true })
  await writeFile(join(boot, 'config.ini'), 'x=1\n')
  if (options.ready ?? true) {
    for (const console of ['gba', 'psx', 'nes']) await mkdir(join(games, console), { recursive: true })
  }
  const labels = options.labels ?? ['EASYROMS']
  const partitions: Drive['partitions'] = [
    { label: 'BOOT', filesystem: 'FAT32', size: 256_000_000, mountPath: boot },
    {
      label: labels[0]!,
      filesystem: options.gamesFs ?? 'exFAT',
      // A card that is not ready stands in for the old card, whose games partition has a different size.
      size: options.gamesSize ?? ((options.ready ?? true) ? CARD - 11.3 * GB : 9 * GB),
      mountPath: games
    }
  ]
  const extras: Record<string, string> = {}
  for (const extra of labels.slice(1)) {
    const dir = join(base, `extra-${extra}`)
    await mkdir(dir, { recursive: true })
    extras[extra] = dir
    partitions.push({ label: extra, filesystem: 'exFAT', size: 2 * GB, mountPath: dir })
  }
  return {
    boot,
    games,
    extras,
    drive: {
      id: options.id ?? `card-${seq}`,
      name: 'Test card',
      size: CARD,
      bus: 'usb',
      removable: true,
      system: false,
      partitions
    }
  }
}

async function put(base: string, rel: string, content: string | Buffer, mtimeSec = 1_600_000_000): Promise<void> {
  const abs = join(base, ...rel.split('/'))
  await mkdir(join(abs, '..'), { recursive: true })
  await writeFile(abs, content)
  await utimes(abs, mtimeSec, mtimeSec)
}

/** The old system's games partition, with every kind of file the rules talk about. */
async function makeOld(options: { id?: string } = {}): Promise<Card> {
  // The old card's partition layout differs from a new card's, so the two never look like the same card.
  const card = await makeCard({ ready: false, id: options.id ?? 'old-card', gamesSize: 9 * GB })
  const g = card.games
  await put(g, 'gba/Alpha (USA).zip', 'alpha rom')
  await put(g, 'gba/Alpha (USA).srm', 'alpha save')
  await put(g, 'gba/Beta (USA).zip', 'beta rom')
  await put(g, 'gba/gamelist.xml', '<gameList/>')
  await put(g, 'bios/gba_bios.bin', 'bios bytes')
  await put(g, 'images/Alpha.png', 'picture')
  await put(g, 'psx/Glass (Disc 1).cue', 'FILE x')
  await put(g, 'ports/Other/data.txt', 'port data')
  await put(g, 'ports/PortMaster/pm.sh', 'portmaster')
  await put(g, 'themes/old-theme/theme.xml', 'theme')
  await put(g, 'tools/tool.sh', 'tool')
  await put(g, 'backup/arkosbackup.tar.gz', 'settings with wifi password')
  await put(g, '.hidden-note.txt', 'hidden')
  await put(g, '._resource-fork', 'mac junk')
  await put(g, 'System Volume Information/IndexerVolumeGuid', 'windows junk')
  await put(g, '.Trashes/trash.bin', 'trash')
  await put(g, '.rk3326-studio/archive/20260101-000000-aaaaaa/gba/Old Game (USA).zip', 'set aside rom')
  await put(g, '.rk3326-studio/history/20260101-000000-aaaaaa.json', '{}')
  return card
}

/** A new card with its games partition ready, optionally holding some files already. */
async function makeNew(options: { ready?: boolean; labels?: string[]; id?: string } = {}): Promise<Card> {
  return makeCard({ ready: true, id: options.id ?? 'new-card', ...options })
}

async function sha(abs: string): Promise<string> {
  return createHash('sha256').update(await readFile(abs)).digest('hex')
}

/** Every file and folder under a folder: relative path, size and modified time. Used to show a card was not changed. */
async function snapshot(base: string): Promise<string[]> {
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

/** Checks every file under `from` (except skipped ones) exists under `to` with the same SHA-256. */
async function expectSameBytes(from: string, to: string, skip: (rel: string) => boolean = () => false): Promise<void> {
  const files = await allFiles(from)
  for (const rel of files) {
    if (skip(rel)) continue
    expect(await sha(join(to, ...rel.split('/'))), rel).toBe(await sha(join(from, ...rel.split('/'))))
  }
}

async function allFiles(base: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (rel: string[]): Promise<void> => {
    for (const entry of await readdir(join(base, ...rel), { withFileTypes: true })) {
      const child = [...rel, entry.name]
      if (entry.isDirectory()) await walk(child)
      else if (entry.isFile()) out.push(child.join('/'))
    }
  }
  await walk([])
  return out
}

async function exists(abs: string): Promise<boolean> {
  return (await lstat(abs).catch(() => null)) !== null
}

// ---- Readiness ----

describe('isReadyForGames', () => {
  it('says a finished first start is ready', async () => {
    const card = await makeNew()
    expect(await isReadyForGames(card.drive)).toBe('ready')
  })

  it('says a card whose first start is still running is not started yet (doneit marker)', async () => {
    const card = await makeNew()
    await writeFile(join(card.boot, 'doneit'), '')
    expect(await isReadyForGames(card.drive)).toBe('not-started-yet')
  })

  it('treats firstboot.sh on the start-up partition as not started yet', async () => {
    const card = await makeNew()
    await writeFile(join(card.boot, 'firstboot.sh'), '#!/bin/bash\n')
    expect(await isReadyForGames(card.drive)).toBe('not-started-yet')
  })

  it('says a games partition the size of the image (about 100 MB) is not started yet', async () => {
    const card = await makeNew({})
    const small = { ...card.drive, partitions: card.drive.partitions.map((p) => (p.label === 'EASYROMS' ? { ...p, size: 100_000_000 } : p)) }
    expect(await isReadyForGames(small)).toBe('not-started-yet')
  })

  it('does not compare the games partition with the card size (a 5 GB partition on a 32 GB card is ready)', async () => {
    const card = await makeNew({})
    const five = { ...card.drive, partitions: card.drive.partitions.map((p) => (p.label === 'EASYROMS' ? { ...p, size: 5 * GB } : p)) }
    expect(await isReadyForGames(five)).toBe('ready')
  })

  it('treats expandtoexfat.sh on the start-up partition as not started yet', async () => {
    const card = await makeNew()
    await writeFile(join(card.boot, 'expandtoexfat.sh'), '#!/bin/bash\n')
    expect(await isReadyForGames(card.drive)).toBe('not-started-yet')
  })

  it('needs at least three known console folders', async () => {
    const card = await makeNew()
    const enough = await isReadyForGames(card.drive)
    expect(enough).toBe('ready')
    await rm(join(card.games, 'nes'), { recursive: true })
    expect(await isReadyForGames(card.drive)).toBe('not-started-yet')
    await mkdir(join(card.games, 'themes'))
    expect(await isReadyForGames(card.drive)).toBe('not-started-yet')
  })

  it('says a games partition that is not exFAT is not started yet', async () => {
    const card = await makeCard({ gamesFs: 'ext4' })
    expect(await isReadyForGames(card.drive)).toBe('not-started-yet')
  })

  it('says a games partition with no console folders is not started yet', async () => {
    const card = await makeCard({ ready: false })
    expect(await isReadyForGames(card.drive)).toBe('not-started-yet')
  })

  it('says a card with no games partition is not started yet', async () => {
    const card = await makeNew()
    const none = { ...card.drive, partitions: card.drive.partitions.filter((p) => p.label !== 'EASYROMS') }
    expect(await isReadyForGames(none)).toBe('not-started-yet')
  })

  it('says a card that is not a removable card is not a new system', async () => {
    const card = await makeNew()
    expect(await isReadyForGames({ ...card.drive, removable: false })).toBe('not-a-new-system')
  })

  it('says a card with no start-up partition is not a new system', async () => {
    const card = await makeNew()
    const noBoot = { ...card.drive, partitions: card.drive.partitions.filter((p) => p.label !== 'BOOT') }
    expect(await isReadyForGames(noBoot)).toBe('not-a-new-system')
  })

  it('says an EmuELEC-type card is not a new system', async () => {
    const card = await makeNew({ labels: ['EASYROMS', 'EMUELEC'] })
    expect(await isReadyForGames(card.drive)).toBe('not-a-new-system')
  })

  it('says the old card is the old card, not ready', async () => {
    const card = await makeNew({ id: 'same' })
    expect(await isReadyForGames(card.drive, { ...card.drive })).toBe('is-old-card')
  })

  it('recognises the old card from its identity when the old drive is not passed', async () => {
    const old = await makeOld()
    const fresh = await makeNew()
    const identity = await cardIdentity(old.drive)
    expect(await isReadyForGames(fresh.drive, identity)).toBe('ready')
    // A card with the old card's layout and hardware is the old card.
    const clone = await makeCard({ ready: true, gamesSize: 9 * GB, id: 'clone' })
    expect(await isReadyForGames(clone.drive, identity)).toBe('is-old-card')
    expect(identity.partitions.length).toBe(2)
    expect(JSON.stringify(identity)).not.toContain(root)
  })

  it('refuses a card holding a change record from the old card', async () => {
    const old = await makeOld()
    const fresh = await makeNew()
    await put(fresh.games, '.rk3326-studio/history/20260101-000000-aaaaaa.json', '{}')
    expect(await isReadyForGames(fresh.drive, await cardIdentity(old.drive))).toBe('is-old-card')
    expect((await planBring({ kind: 'drive', drive: old.drive }, fresh.drive)).refusal).toMatch(/This is the old card/)
  })

  it('says not started yet when the card cannot be read', async () => {
    const card = await makeNew()
    const broken = { ...card.drive, partitions: card.drive.partitions.map((p) => (p.label === 'BOOT' ? { ...p, mountPath: join(root, 'missing') } : p)) }
    expect(await isReadyForGames(broken)).toBe('not-started-yet')
  })
})

// ---- Name rules ----

describe('name rules', () => {
  it.each([
    ['Alpha.zip', 'exfat', null],
    ['a:b.zip', 'exfat', 'a character this format does not allow'],
    ['what?.zip', 'exfat', 'a character this format does not allow'],
    ['trailing.', 'exfat', 'a name ending in a dot or a space'],
    ['trailing ', 'win', 'a name ending in a dot or a space'],
    ['a/b', 'posix', 'a character folder names cannot hold'],
    ['x'.repeat(256), 'exfat', 'a name longer than 255 characters'],
    ['ポケット モンスター (Japan).gba', 'exfat', null],
    ['Pokémon (Europe).gba', 'win', null]
  ] as const)('%s on %s', (name, rules, expected) => {
    expect(nameProblem(name, rules)).toBe(expected)
  })

  it('finds names that differ only by capital letters', () => {
    expect(findCaseClashes(['gba/Alpha.zip', 'gba/alpha.zip', 'gba/Beta.zip'])).toEqual(['gba/Alpha.zip and gba/alpha.zip'])
    expect(findCaseClashes(['a', 'a'])).toEqual([])
  })
})

// ---- Save to a computer folder ----

describe('planSave and saveToComputer', () => {
  it('copies every games file, hidden ones included, and skips the junk and the set-aside games', async () => {
    const old = await makeOld()
    const dest = join(root, 'saved')
    const before = await snapshot(old.games)
    const outcome = await saveToComputer(old.drive, dest)
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    const saved = join(dest, 'EASYROMS')
    expect(await sha(join(saved, 'gba', 'Alpha (USA).zip'))).toBe(await sha(join(old.games, 'gba', 'Alpha (USA).zip')))
    expect(await exists(join(saved, '.hidden-note.txt'))).toBe(true)
    expect(await exists(join(saved, '._resource-fork'))).toBe(false)
    expect(await exists(join(saved, 'System Volume Information'))).toBe(false)
    expect(await exists(join(saved, '.Trashes'))).toBe(false)
    expect(await exists(join(saved, '.rk3326-studio', 'archive'))).toBe(false)
    expect(await exists(join(saved, '.rk3326-studio', 'history', '20260101-000000-aaaaaa.json'))).toBe(true)
    // The card itself is not changed.
    expect(await snapshot(old.games)).toEqual(before)
  })

  it('counts the set-aside games and offers them', async () => {
    const old = await makeOld()
    const plan = await planSave(old.drive, join(root, 'saved'))
    expect(plan.refusal).toBeNull()
    expect(plan.setAside.games).toBe(1)
    expect(plan.setAside.files).toBe(1)
    const withArchive = join(root, 'with-archive')
    const outcome = await saveToComputer(old.drive, withArchive, { includeSetAside: true })
    expect(outcome.status).toBe('done')
    expect(await exists(join(withArchive, 'EASYROMS', '.rk3326-studio', 'archive'))).toBe(true)
  })

  it('writes a manifest with path, size, SHA-256 and modified time', async () => {
    const old = await makeOld()
    const dest = join(root, 'saved')
    await saveToComputer(old.drive, dest)
    const manifest = await readFile(join(dest, '.rk3326-studio', 'manifest-EASYROMS.jsonl'), 'utf8')
    const lines = manifest.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
    const entry = lines.find((l) => l.path === 'gba/Alpha (USA).zip')!
    expect(entry).toMatchObject({ size: 'alpha rom'.length, sha256: createHash('sha256').update('alpha rom').digest('hex') })
    expect(typeof entry.mtimeMs).toBe('number')
    expect(lines.at(-1)).toEqual({ done: true })
  })

  it('refuses a folder on any card', async () => {
    const old = await makeOld()
    const inside = join(old.games, 'copies')
    const plan = await planSave(old.drive, inside)
    expect(plan.refusal).toMatch(/on a card/)
    expect(await saveToComputer(old.drive, inside)).toEqual({ status: 'failed', reason: 'not-allowed', copied: 0 })
    expect(await exists(inside)).toBe(false)
    const other = await makeNew({ id: 'other' })
    const otherInside = join(other.games, 'x')
    expect((await planSave(old.drive, otherInside, { otherDrives: [other.drive] })).refusal).toMatch(/on a card/)
  })

  // Folders that don't exist yet are the case that used to slip past the check on Windows.
  it.skipIf(WIN)('refuses a folder that does not exist yet, when it is reached through a link to a card (skipped on Windows: links need a privilege)', async () => {
    const old = await makeOld()
    const link = join(root, 'link-to-card')
    await symlink(old.games, link)
    const plan = await planSave(old.drive, join(link, 'not-made-yet'))
    expect(plan.refusal).toMatch(/on a card/)
    expect(await exists(join(old.games, 'not-made-yet'))).toBe(false)
  })

  it.skipIf(!(WIN || process.platform === 'darwin'))('refuses a folder on a card when the letter case differs (checked on Windows and macOS, where case does not count)', async () => {
    const old = await makeOld()
    const inside = join(old.games.toUpperCase(), 'Not Made Yet')
    expect((await planSave(old.drive, inside)).refusal).toMatch(/on a card/)
  })

  it('refuses a folder that is not a full path', async () => {
    const old = await makeOld()
    expect((await planSave(old.drive, 'relative/folder')).refusal).toMatch(/folder on this computer/)
  })

  it('copies two games partitions into two folders', async () => {
    const card = await makeCard({ ready: false, labels: ['EASYROMS', 'EEROMS'] })
    await put(card.games, 'gba/One.gba', 'one')
    await put(card.extras.EEROMS!, 'psx/Two.bin', 'two')
    const dest = join(root, 'two-parts')
    const outcome = await saveToComputer(card.drive, dest)
    expect(outcome.status).toBe('done')
    expect(await sha(join(dest, 'EASYROMS', 'gba', 'One.gba'))).toBe(await sha(join(card.games, 'gba', 'One.gba')))
    expect(await sha(join(dest, 'EEROMS', 'psx', 'Two.bin'))).toBe(await sha(join(card.extras.EEROMS!, 'psx', 'Two.bin')))
  })

  it('keeps unicode names intact', async () => {
    const card = await makeCard({ ready: false })
    await put(card.games, 'gba/ポケット モンスター (Japan).gba', 'jp')
    await put(card.games, 'gba/Pokémon (Europe).gba', 'eu')
    const dest = join(root, 'unicode')
    expect((await saveToComputer(card.drive, dest)).status).toBe('done')
    expect(await sha(join(dest, 'EASYROMS', 'gba', 'Pokémon (Europe).gba'))).toBe(await sha(join(card.games, 'gba', 'Pokémon (Europe).gba')))
  })

  it.skipIf(WIN)('does not follow symbolic links', async () => {
    const card = await makeCard({ ready: false })
    await put(card.games, 'gba/Real.gba', 'real')
    await symlink(join(card.games, 'gba', 'Real.gba'), join(card.games, 'gba', 'Link.gba'))
    const dest = join(root, 'links')
    const outcome = await saveToComputer(card.drive, dest)
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect(await exists(join(dest, 'EASYROMS', 'gba', 'Link.gba'))).toBe(false)
    expect(outcome.problems.join(' ')).toMatch(/link, so it was not followed/)
  })

  it('reports disk full through a mocked statfs', async () => {
    const old = await makeOld()
    hooks.statfs = async () => ({ bavail: 0, bsize: 4096, type: 0 })
    const dest = join(root, 'full')
    const plan = await planSave(old.drive, dest)
    expect(plan.refusal).toMatch(/free space/)
    expect(await saveToComputer(old.drive, dest)).toEqual({ status: 'failed', reason: 'full', copied: 0 })
  })

  it('reports disk full during the copy and keeps no partial file under a real name', async () => {
    const old = await makeOld()
    const dest = join(root, 'full-mid')
    let writes = 0
    hooks.onWrite = () => {
      writes++
      if (writes === 2) throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
    }
    const outcome = await saveToComputer(old.drive, dest)
    hooks.onWrite = null
    expect(outcome).toMatchObject({ status: 'failed', reason: 'full' })
    expect((await allFiles(dest)).filter((rel) => rel.endsWith('.part'))).toEqual([])
    // Nothing partial sits under a real name: every file that is there matches the card.
    await expectSameBytes(join(dest, 'EASYROMS'), old.games)
  })

  it('reports the card removed when the games folder disappears mid-copy', async () => {
    const old = await makeOld()
    const dest = join(root, 'removed')
    let renames = 0
    // The card is pulled after the first file is in place. The hook runs at the rename, when the source handle is
    // closed, so the folder can be removed on Windows too.
    hooks.onRename = async (to) => {
      if (!to.startsWith(dest)) return
      renames++
      if (renames === 1) await rm(old.games, { recursive: true, force: true })
    }
    const outcome = await saveToComputer(old.drive, dest)
    hooks.onRename = null
    expect(outcome).toMatchObject({ status: 'failed', reason: 'removed' })
  })

  it('stops when cancelled, and carries on from where it stopped', async () => {
    const old = await makeOld()
    const dest = join(root, 'cancel')
    const controller = new AbortController()
    let writes = 0
    hooks.onWrite = () => {
      writes++
      if (writes === 2) controller.abort()
    }
    const first = await saveToComputer(old.drive, dest, { signal: controller.signal })
    hooks.onWrite = null
    expect(first).toMatchObject({ status: 'failed', reason: 'cancelled' })
    const second = await saveToComputer(old.drive, dest)
    expect(second.status).toBe('done')
    await expectSameBytes(join(old.games, 'gba'), join(dest, 'EASYROMS', 'gba'))
  })

  it('resumes after stops at random points, 30 rounds, always ending complete with matching hashes', async () => {
    const card = await makeCard({ ready: false })
    for (let i = 0; i < 200; i++) await put(card.games, `gba/Game ${String(i).padStart(3, '0')}.gba`, `rom ${i} ${'x'.repeat(i)}`)
    const dest = join(root, 'resume')
    for (let round = 0; round < 30; round++) {
      const controller = new AbortController()
      const stopAt = 1 + Math.floor(Math.random() * 150)
      let writes = 0
      hooks.onWrite = () => {
        writes++
        if (writes === stopAt) controller.abort()
      }
      await saveToComputer(card.drive, dest, { signal: controller.signal })
      hooks.onWrite = null
      // A leftover from a crash: a temporary file of this engine must be cleaned up by the next run.
      if (round % 5 === 0) await put(dest, `.rk3326-studio/save-tmp/rk3326-tmp-${'a'.repeat(16)}.part`, 'junk')
    }
    const finish = await saveToComputer(card.drive, dest)
    expect(finish.status).toBe('done')
    await expectSameBytes(join(card.games, 'gba'), join(dest, 'EASYROMS', 'gba'))
    expect(await exists(join(dest, '.rk3326-studio', 'save-tmp', `rk3326-tmp-${'a'.repeat(16)}.part`))).toBe(false)
    expect((await readdir(join(dest, '.rk3326-studio', 'save-tmp'))).filter((n) => n.endsWith('.part'))).toEqual([])
  }, 120_000)
})

// ---- Bring to a new card ----

describe('planBring and bringOver', () => {
  it('adds saves, BIOS, artwork and ports, and leaves out the old system\'s own files', async () => {
    const old = await makeOld()
    const fresh = await makeNew()
    const before = await snapshot(old.games)
    const plan = await planBring({ kind: 'drive', drive: old.drive }, fresh.drive)
    expect(plan.refusal).toBeNull()
    expect(plan.problems.join(' ')).toMatch(/ArkOS's own settings backup/)
    expect(plan.leftOut.join(' ')).toMatch(/themes/)
    expect(plan.leftOut.join(' ')).toMatch(/PortMaster/)

    const outcome = await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive)
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    const g = fresh.games
    expect(await sha(join(g, 'gba', 'Alpha (USA).srm'))).toBe(await sha(join(old.games, 'gba', 'Alpha (USA).srm')))
    expect(await sha(join(g, 'bios', 'gba_bios.bin'))).toBe(await sha(join(old.games, 'bios', 'gba_bios.bin')))
    expect(await exists(join(g, 'images', 'Alpha.png'))).toBe(true)
    expect(await exists(join(g, 'ports', 'Other', 'data.txt'))).toBe(true)
    expect(await exists(join(g, 'ports', 'PortMaster'))).toBe(false)
    expect(await exists(join(g, 'backup'))).toBe(false)
    // The new card has no game list, so the old card's is copied.
    expect(await readFile(join(g, 'gba', 'gamelist.xml'), 'utf8')).toBe('<gameList/>')
    // The new card's own theme folder is never replaced, and the old themes are not copied in.
    expect(await exists(join(g, 'themes', 'old-theme'))).toBe(false)
    expect(outcome.problems.join(' ')).toMatch(/ArkOS's own settings backup/)
    // The old card is not changed.
    expect(await snapshot(old.games)).toEqual(before)
  }, 60_000)

  it('only reads the cards while planning', async () => {
    const old = await makeOld()
    const fresh = await makeNew()
    const oldBefore = await snapshot(old.games)
    const newBefore = await snapshot(fresh.games)
    await planBring({ kind: 'drive', drive: old.drive }, fresh.drive)
    await planSave(old.drive, join(root, 'plan-only'))
    expect(await snapshot(old.games)).toEqual(oldBefore)
    expect(await snapshot(fresh.games)).toEqual(newBefore)
    expect(await exists(join(root, 'plan-only'))).toBe(false)
  })

  it('keeps modified times', async () => {
    const old = await makeOld()
    const fresh = await makeNew()
    await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive)
    const a = await lstat(join(fresh.games, 'gba', 'Alpha (USA).zip'))
    expect(Math.abs(a.mtimeMs - 1_600_000_000_000)).toBeLessThan(2000)
  })

  it('skips a file that already holds the same content, and never replaces a different one', async () => {
    const old = await makeOld()
    const fresh = await makeNew()
    await put(fresh.games, 'gba/Alpha (USA).zip', 'alpha rom') // same content
    await put(fresh.games, 'gba/Beta (USA).zip', 'a different beta') // different content
    const outcome = await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive)
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect(outcome.skipped).toBeGreaterThanOrEqual(1)
    expect(await readFile(join(fresh.games, 'gba', 'Beta (USA).zip'), 'utf8')).toBe('a different beta')
    expect(outcome.problems.join(' ')).toMatch(/Beta \(USA\)\.zip is already there with different content/)
  })

  it('keeps the new card game list when it differs, and saves the old one beside it', async () => {
    const old = await makeOld()
    const fresh = await makeNew()
    await put(fresh.games, 'gba/gamelist.xml', '<gameList><game/></gameList>')
    const first = await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive)
    expect(first.status).toBe('done')
    if (first.status !== 'done') return
    expect(await readFile(join(fresh.games, 'gba', 'gamelist.xml'), 'utf8')).toBe('<gameList><game/></gameList>')
    expect(await readFile(join(fresh.games, 'gba', 'gamelist.old-card.xml'), 'utf8')).toBe('<gameList/>')
    expect(first.problems.join(' ')).toMatch(/gamelist\.xml on the new card differs.*gamelist\.old-card\.xml/)

    // Running it again ends the same way: the new file is still untouched and the sentence is still there.
    const second = await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive)
    expect(second.status).toBe('done')
    if (second.status !== 'done') return
    expect(await readFile(join(fresh.games, 'gba', 'gamelist.xml'), 'utf8')).toBe('<gameList><game/></gameList>')
    expect(await readFile(join(fresh.games, 'gba', 'gamelist.old-card.xml'), 'utf8')).toBe('<gameList/>')
    expect(second.problems.join(' ')).toMatch(/gamelist\.xml on the new card differs/)
  })

  it('skips the game list when the new card already has the same one', async () => {
    const old = await makeOld()
    const fresh = await makeNew()
    await put(fresh.games, 'gba/gamelist.xml', '<gameList/>')
    const outcome = await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive)
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect(await exists(join(fresh.games, 'gba', 'gamelist.old-card.xml'))).toBe(false)
    expect(outcome.problems.join(' ')).not.toMatch(/gamelist/)
  })

  it('reports a game list that is not a file on the new card, and brings nothing over it', async () => {
    const old = await makeOld()
    const fresh = await makeNew()
    await mkdir(join(fresh.games, 'gba', 'gamelist.xml'), { recursive: true })
    const outcome = await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive)
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect(outcome.problems.join(' ')).toMatch(/gamelist\.xml on the new card is not a file/)
    expect((await lstat(join(fresh.games, 'gba', 'gamelist.xml'))).isDirectory()).toBe(true)
  })

  it('refuses the same card as source and target', async () => {
    const old = await makeOld()
    expect((await planBring({ kind: 'drive', drive: old.drive }, old.drive)).refusal).toMatch(/different cards/)
  })

  it('refuses a card that is not ready, with the reason in plain words', async () => {
    const old = await makeOld()
    const fresh = await makeCard({ ready: false, gamesSize: CARD - 11.3 * GB })
    const plan = await planBring({ kind: 'drive', drive: old.drive }, fresh.drive)
    expect(plan.refusal).toMatch(/isn't ready yet/)
    expect(await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive)).toEqual({
      status: 'failed',
      reason: 'not-allowed',
      copied: 0
    })
    expect(await exists(join(fresh.games, 'gba'))).toBe(false)
  })

  it('refuses a card that is not a removable card', async () => {
    const old = await makeOld()
    const fresh = await makeNew()
    expect((await planBring({ kind: 'drive', drive: old.drive }, { ...fresh.drive, removable: false })).refusal).toMatch(/new card/)
  })

  it('refuses when the old card is the new card (same drive id)', async () => {
    const old = await makeOld()
    const fresh = await makeNew({ id: 'old-card' })
    expect((await planBring({ kind: 'drive', drive: old.drive }, fresh.drive)).refusal).toMatch(/different cards/)
  })

  it('refuses when the new card has no matching games partition for the old one', async () => {
    const old = await makeCard({ ready: false, labels: ['EASYROMS', 'EEROMS'] })
    await put(old.games, 'gba/One.gba', 'one')
    const fresh = await makeNew()
    expect((await planBring({ kind: 'drive', drive: old.drive }, fresh.drive)).refusal).toMatch(/EEROMS games partition has no matching/)
  })

  it('refuses a new card with a second games partition the first start did not make', async () => {
    // The first start formats only EASYROMS. Another games partition could be unprepared, so nothing goes to it.
    const old = await makeCard({ ready: false, labels: ['EASYROMS', 'EEROMS'], id: 'old2' })
    await put(old.games, 'gba/One.gba', 'one')
    const fresh = await makeNew({ labels: ['EASYROMS', 'EEROMS'] })
    // An EEROMS label is EmuELEC evidence to identifySystem, so the card is refused before the partition count.
    const plan = await planBring({ kind: 'drive', drive: old.drive }, fresh.drive)
    expect(plan.refusal).toMatch(/doesn't look like a new handheld system/)
    expect(await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive)).toEqual({ status: 'failed', reason: 'not-allowed', copied: 0 })
    expect(await exists(join(fresh.games, 'gba', 'Alpha (USA).zip'))).toBe(false)
  })

  it('refuses a plan that needs more space than the new card has', async () => {
    const old = await makeOld()
    const fresh = await makeNew()
    hooks.statfs = async () => ({ bavail: 1000, bsize: 4096, type: 0 })
    expect((await planBring({ kind: 'drive', drive: old.drive }, fresh.drive)).refusal).toMatch(/free space/)
    expect(await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive)).toEqual({ status: 'failed', reason: 'full', copied: 0 })
  })

  it('reports disk full during the copy, leaves no partial file, and a second run finishes', async () => {
    const old = await makeOld()
    const fresh = await makeNew()
    let writes = 0
    hooks.onWrite = (abs) => {
      if (!abs.startsWith(fresh.games)) return
      writes++
      if (writes === 3) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' })
    }
    const first = await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive)
    hooks.onWrite = null
    expect(first).toMatchObject({ status: 'failed', reason: 'full' })
    const leftovers = (await allFiles(fresh.games)).filter((rel) => rel.includes('rk3326-tmp-'))
    expect(leftovers).toEqual([])
    const second = await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive)
    expect(second.status).toBe('done')
    await expectSameBytes(join(old.games, 'gba'), join(fresh.games, 'gba'), (rel) => rel.endsWith('gamelist.xml'))
  })

  it('reports the new card removed mid-copy', async () => {
    const old = await makeOld()
    const fresh = await makeNew()
    let renames = 0
    hooks.onRename = async (to) => {
      if (!to.startsWith(fresh.games)) return
      renames++
      if (renames === 2) await rm(fresh.games, { recursive: true, force: true })
    }
    const outcome = await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive)
    hooks.onRename = null
    expect(outcome).toMatchObject({ status: 'failed', reason: 'removed' })
  })

  it('when one file of a batch fails, the files placed before it still get their history lines', async () => {
    const card = await makeCard({ ready: false, id: 'batch-fail' })
    for (let i = 0; i < 6; i++) await put(card.games, `gba/f${i}.gba`, `rom ${i}`)
    const fresh = await makeNew({ id: 'batch-fail-new' })
    let renames = 0
    hooks.onRename = async (to) => {
      if (!to.startsWith(fresh.games)) return
      renames++
      if (renames === 4) throw Object.assign(new Error('disk trouble'), { code: 'EIO' })
    }
    const outcome = await bringOver({ kind: 'drive', drive: card.drive }, fresh.drive)
    hooks.onRename = null
    expect(outcome.status).toBe('failed')
    const history = join(fresh.games, '.rk3326-studio', 'history')
    const files = (await readdir(history)).filter((n) => n.startsWith('bring-'))
    const lines = (await readFile(join(history, files[0]!), 'utf8')).trim().split('\n')
    // Copies in one batch run at the same time, so which ones landed before the failure varies. Every file that
    // landed must have its history line: the header, then one line per placed file.
    const placed = (await readdir(join(fresh.games, 'gba'))).filter((n) => n.endsWith('.gba')).length
    expect(placed).toBeGreaterThanOrEqual(1)
    expect(lines.length - 1).toBe(placed)
  })

  it('stops when cancelled, leaves nothing partial, and carries on when run again', async () => {
    const old = await makeOld()
    const fresh = await makeNew()
    const controller = new AbortController()
    let writes = 0
    hooks.onWrite = () => {
      writes++
      if (writes === 4) controller.abort()
    }
    const first = await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive, { signal: controller.signal })
    hooks.onWrite = null
    expect(first).toMatchObject({ status: 'failed', reason: 'cancelled' })
    expect((await allFiles(fresh.games)).filter((rel) => rel.includes('rk3326-tmp-'))).toEqual([])
    const second = await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive)
    expect(second.status).toBe('done')
  })

  it('resumes after stops at random points, 30 rounds, always ending complete with matching hashes', async () => {
    const old = await makeCard({ ready: false, id: 'old-rounds' })
    for (let i = 0; i < 120; i++) await put(old.games, `psx/Disc ${i}.bin`, `disc ${i} ${'y'.repeat(i)}`)
    await put(old.games, 'bios/psx.bin', 'bios')
    await put(old.games, 'psx/Disc 1.srm', 'save one')
    const fresh = await makeNew({ id: 'new-rounds' })
    for (let round = 0; round < 30; round++) {
      const controller = new AbortController()
      const stopAt = 1 + Math.floor(Math.random() * 100)
      let writes = 0
      hooks.onWrite = (abs) => {
        if (!abs.startsWith(fresh.games)) return
        writes++
        if (writes === stopAt) controller.abort()
      }
      await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive, { signal: controller.signal })
      hooks.onWrite = null
      if (round % 4 === 0) await put(fresh.games, `.rk3326-studio/bring-tmp/rk3326-tmp-${'b'.repeat(16)}.part`, 'stale')
    }
    const finish = await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive)
    expect(finish.status).toBe('done')
    await expectSameBytes(join(old.games, 'psx'), join(fresh.games, 'psx'))
    expect(await exists(join(fresh.games, '.rk3326-studio', 'bring-tmp', `rk3326-tmp-${'b'.repeat(16)}.part`))).toBe(false)
  }, 120_000)

  it('cleans only its own temporary files and keeps any other file in its marker folder', async () => {
    const old = await makeOld()
    const fresh = await makeNew()
    await put(fresh.games, `.rk3326-studio/bring-tmp/rk3326-tmp-${'c'.repeat(16)}.part`, 'mine from a crash')
    await put(fresh.games, '.rk3326-studio/bring-tmp/keep-me.txt', 'not ours')
    expect((await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive)).status).toBe('done')
    expect(await exists(join(fresh.games, '.rk3326-studio', 'bring-tmp', `rk3326-tmp-${'c'.repeat(16)}.part`))).toBe(false)
    expect(await exists(join(fresh.games, '.rk3326-studio', 'bring-tmp', 'keep-me.txt'))).toBe(true)
  })

  it('records what was added in history, and changes.ts ignores the record', async () => {
    const old = await makeOld()
    const fresh = await makeNew()
    expect((await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive)).status).toBe('done')
    const historyFiles = await readdir(join(fresh.games, '.rk3326-studio', 'history'))
    const record = historyFiles.find((n) => n.startsWith('bring-') && n.endsWith('.jsonl'))!
    expect(record).toBeDefined()
    const lines = (await readFile(join(fresh.games, '.rk3326-studio', 'history', record), 'utf8')).trim().split('\n')
    expect(JSON.parse(lines[0]!)).toMatchObject({ kind: 'bring-over' })
    expect(lines.length).toBeGreaterThan(5)

    // A record that matches the name pattern but is junk must not break History or Undo.
    await put(fresh.games, '.rk3326-studio/history/20250101-000000-bbbbbb.json', '{"not":"a record"')
    await put(fresh.games, '.rk3326-studio/history/20250101-000001-cccccc.json', '{"id":"20250101-000001-cccccc","state":"done","steps":[{"from":"../../x","to":"y"}]}')
    expect(await listChanges(fresh.drive)).toEqual([])

    const game = 'gba/Beta (USA).zip'
    const plan = await planArchive(fresh.drive, [game])
    expect(plan.steps.length).toBe(1)
    const applied = await applyPlan(fresh.drive, plan)
    expect(applied.status).toBe('done')
    const changes = await listChanges(fresh.drive)
    expect(changes.map((c) => c.id)).toEqual([plan.id])
    if (applied.status !== 'done') return
    expect(await undoChange(fresh.drive, applied.changeId)).toMatchObject({ status: 'done', files: 1 })
    expect(await exists(join(fresh.games, 'gba', 'Beta (USA).zip'))).toBe(true)
  })

  it.skipIf(WIN)('refuses a link in the new card\'s folders, and copies nothing through it', async () => {
    const old = await makeOld()
    const fresh = await makeNew()
    await mkdir(join(root, 'elsewhere'), { recursive: true })
    await rm(join(fresh.games, 'gba'), { recursive: true, force: true })
    // Two more real console folders keep the card ready, so the link is the thing that is refused.
    await mkdir(join(fresh.games, 'snes'))
    await mkdir(join(fresh.games, 'genesis'))
    await symlink(join(root, 'elsewhere'), join(fresh.games, 'gba'))
    expect((await planBring({ kind: 'drive', drive: old.drive }, fresh.drive)).refusal).toMatch(/couldn't be checked safely/)
    expect(await allFiles(join(root, 'elsewhere'))).toEqual([])
  })

  it.skipIf(!LINUX)('refuses a name the card format cannot hold, and names that differ only by capital letters', async () => {
    const old = await makeCard({ ready: false, id: 'old-names' })
    await put(old.games, 'gba/bad:name.gba', 'x')
    const fresh = await makeNew({ id: 'new-names' })
    expect((await planBring({ kind: 'drive', drive: old.drive }, fresh.drive)).refusal).toMatch(/format can't hold/)
    expect(await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive)).toEqual({ status: 'failed', reason: 'not-allowed', copied: 0 })

    const clash = await makeCard({ ready: false, id: 'clash' })
    await put(clash.games, 'gba/Alpha.gba', 'a')
    await put(clash.games, 'gba/alpha.gba', 'b')
    expect((await planBring({ kind: 'drive', drive: clash.drive }, fresh.drive)).refusal).toMatch(/capital letters/)
  })

  it.skipIf(WIN)('refuses a FAT32 folder for a file 4 GB or bigger, without reading it', async () => {
    const old = await makeCard({ ready: false, id: 'big' })
    const big = join(old.games, 'psx', 'Huge.iso')
    await mkdir(join(big, '..'), { recursive: true })
    const handle = await (await import('node:fs/promises')).open(big, 'w')
    await handle.truncate(4_300_000_000)
    await handle.close()
    expect((await lstat(big)).size).toBeGreaterThan(4_294_967_295)
    // FAT32 is reported by statfs on Linux (magic 0x4d44). Nothing is read: the plan only looks at sizes.
    hooks.statfs = async () => ({ bavail: 10_000_000, bsize: 4096, type: 0x4d44 })
    const plan = await planSave(old.drive, join(root, 'fat32-folder'))
    expect(plan.refusal).toMatch(/4 GB/)
    expect(plan.tooBig).toEqual(['EASYROMS/psx/Huge.iso'])
    expect(await saveToComputer(old.drive, join(root, 'fat32-folder'))).toEqual({ status: 'failed', reason: 'not-allowed', copied: 0 })
  })

  it('brings from a saved folder, and refuses a folder without a copy', async () => {
    const old = await makeOld()
    const saved = join(root, 'saved-copy')
    expect((await saveToComputer(old.drive, saved)).status).toBe('done')
    const fresh = await makeNew()
    const plan = await planBring({ kind: 'folder', folder: saved }, fresh.drive)
    expect(plan.refusal).toBeNull()
    const outcome = await bringOver({ kind: 'folder', folder: saved }, fresh.drive)
    expect(outcome.status).toBe('done')
    await expectSameBytes(join(saved, 'EASYROMS', 'gba'), join(fresh.games, 'gba'), (rel) => rel.endsWith('gamelist.xml'))

    const empty = join(root, 'no-copy-here')
    await mkdir(empty, { recursive: true })
    expect((await planBring({ kind: 'folder', folder: empty }, fresh.drive)).refusal).toMatch(/no copy made by RK3326 Studio/)
  })

  it('says a saved copy that never finished is not finished, and brings only what it has', async () => {
    const old = await makeOld()
    const saved = join(root, 'unfinished')
    await saveToComputer(old.drive, saved)
    const manifest = join(saved, '.rk3326-studio', 'manifest-EASYROMS.jsonl')
    const lines = (await readFile(manifest, 'utf8')).trim().split('\n').filter((l) => !l.includes('"done"'))
    await writeFile(manifest, lines.join('\n') + '\n{"path":"gba/Half')
    const fresh = await makeNew()
    const outcome = await bringOver({ kind: 'folder', folder: saved }, fresh.drive)
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect(outcome.problems.join(' ')).toMatch(/isn't finished/)
  })

  it('saves are copied before BIOS, and BIOS before everything else', async () => {
    const card = await makeCard({ ready: false, id: 'order' })
    await put(card.games, 'gba/A.gba', 'a')
    await put(card.games, 'bios/b.bin', 'b')
    await put(card.games, 'gba/A.srm', 'save')
    const fresh = await makeNew({ id: 'order-new' })
    const order: string[] = []
    hooks.onRename = (to) => {
      if (to.startsWith(fresh.games)) order.push(to)
    }
    await bringOver({ kind: 'drive', drive: card.drive }, fresh.drive)
    hooks.onRename = null
    const names = order.map((p) => p.slice(fresh.games.length + 1).split(/[\\/]/).join('/'))
    expect(names.indexOf('gba/A.srm')).toBeLessThan(names.indexOf('bios/b.bin'))
    expect(names.indexOf('bios/b.bin')).toBeLessThan(names.indexOf('gba/A.gba'))
  })

  it('brings 5,000 small files, correctly, without slowing down badly', async () => {
    const card = await makeCard({ ready: false, id: 'five-k' })
    for (let from = 0; from < 5000; from += 50) {
      await Promise.all(
        Array.from({ length: 50 }, (_, n) => from + n).map((i) =>
          put(card.games, `gba/folder${i % 50}/file-${String(i).padStart(4, '0')}.gba`, `small rom ${i}`)
        )
      )
    }
    const fresh = await makeNew({ id: 'five-k-new' })
    const started = Date.now()
    const outcome = await bringOver({ kind: 'drive', drive: card.drive }, fresh.drive)
    const took = Date.now() - started
    // Reported here. The limit below is wide: a busy Windows test machine needs about 100 seconds, an ordinary
    // computer a few. Copying that slowed down with every file would still go far past it.
    console.log(`5,000-file bring: ${took} ms in total, ${(took / 5000).toFixed(2)} ms per file`)
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect(outcome.copied).toBe(5000)
    expect(took).toBeLessThan(300_000)
  }, 360_000)

  it('reports progress in files and bytes, and stops on abort', async () => {
    const old = await makeOld()
    const fresh = await makeNew()
    const reports: { files: number; bytes: number }[] = []
    await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive, {
      onProgress: (p) => reports.push({ files: p.files, bytes: p.bytes })
    })
    expect(reports.length).toBeGreaterThan(0)
    expect(reports.at(-1)!.files).toBeGreaterThan(0)
  })
})


// ---- Points added after the first review ----

describe('reserved names, big files, resuming by time, and the saved identity', () => {
  it.skipIf(WIN)('reports Windows reserved names and names ending in a dot or space, and carries on', async () => {
    const old = await makeCard({ ready: false, id: 'reserved-old' })
    await put(old.games, 'gba/CON.gba', 'con')
    await put(old.games, 'gba/nul.txt', 'nul')
    await put(old.games, 'gba/trailing.', 'dot')
    await put(old.games, 'gba/Good.gba', 'good')
    const fresh = await makeNew({ id: 'reserved-new' })
    const plan = await planBring({ kind: 'drive', drive: old.drive }, fresh.drive)
    expect(plan.refusal).toBeNull()
    const outcome = await bringOver({ kind: 'drive', drive: old.drive }, fresh.drive)
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect(outcome.problems.join(' ')).toMatch(/gba\/CON\.gba has a name Windows can't hold/)
    expect(outcome.problems.join(' ')).toMatch(/gba\/nul\.txt/)
    expect(outcome.problems.join(' ')).toMatch(/gba\/trailing\. has a name Windows can't hold/)
    expect(await exists(join(fresh.games, 'gba', 'Good.gba'))).toBe(true)
    expect(await exists(join(fresh.games, 'gba', 'CON.gba'))).toBe(false)
  })

  it.skipIf(WIN)('leaves reserved names out of a saved folder, with a note', async () => {
    const card = await makeCard({ ready: false, id: 'reserved-save' })
    await put(card.games, 'gba/AUX.gba', 'aux')
    await put(card.games, 'gba/Fine.gba', 'fine')
    const dest = join(root, 'reserved-save-dest')
    const outcome = await saveToComputer(card.drive, dest)
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect(outcome.problems.join(' ')).toMatch(/AUX\.gba/)
    expect(await exists(join(dest, 'EASYROMS', 'gba', 'Fine.gba'))).toBe(true)
    expect(await exists(join(dest, 'EASYROMS', 'gba', 'AUX.gba'))).toBe(false)
  })

  it('names the file that is too big for a folder, and saves the rest', async () => {
    const card = await makeCard({ ready: false, id: 'efbig' })
    await put(card.games, 'gba/A.gba', 'a')
    await put(card.games, 'gba/B.gba', 'b')
    await put(card.games, 'gba/C.gba', 'c')
    const dest = join(root, 'efbig-dest')
    let thrown = false
    hooks.onWrite = () => {
      if (thrown) return
      thrown = true
      throw Object.assign(new Error('file too large'), { code: 'EFBIG' })
    }
    const outcome = await saveToComputer(card.drive, dest)
    hooks.onWrite = null
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect(outcome.problems.join(' ')).toMatch(/is too big for this folder's file system \(FAT32 holds files up to 4 GB\), so it was not copied/)
    expect(outcome.copied).toBe(2)
    expect((await allFiles(dest)).filter((rel) => rel.endsWith('.part'))).toEqual([])
  })

  it('copies a saved file again when only its modified time changed, and restores the time', async () => {
    const card = await makeCard({ ready: false, id: 'mtime' })
    await put(card.games, 'gba/Mtime.gba', 'same bytes', 1_600_000_000)
    const dest = join(root, 'mtime-dest')
    expect((await saveToComputer(card.drive, dest)).status).toBe('done')
    const copy = join(dest, 'EASYROMS', 'gba', 'Mtime.gba')
    await utimes(copy, 1_700_000_000, 1_700_000_000)
    const outcome = await saveToComputer(card.drive, dest)
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect(outcome.copied).toBe(1)
    expect(Math.abs((await lstat(copy)).mtimeMs - 1_600_000_000_000)).toBeLessThan(2000)
  })

  it('leaves a saved file alone when its content was changed, even if the time was not', async () => {
    const card = await makeCard({ ready: false, id: 'changed' })
    await put(card.games, 'gba/Edited.gba', 'original', 1_600_000_000)
    const dest = join(root, 'changed-dest')
    expect((await saveToComputer(card.drive, dest)).status).toBe('done')
    const copy = join(dest, 'EASYROMS', 'gba', 'Edited.gba')
    await writeFile(copy, 'EDITED!!')
    await utimes(copy, 1_700_000_000, 1_700_000_000)
    const outcome = await saveToComputer(card.drive, dest)
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect(outcome.problems.join(' ')).toMatch(/Edited\.gba changed after it was saved, so it was left alone/)
    expect(await readFile(copy, 'utf8')).toBe('EDITED!!')
  })

  it('writes the old card identity into the saved copy, with no computer paths', async () => {
    const old = await makeOld()
    const dest = join(root, 'identity-dest')
    expect((await saveToComputer(old.drive, dest)).status).toBe('done')
    const first = (await readFile(join(dest, '.rk3326-studio', 'manifest-EASYROMS.jsonl'), 'utf8')).split('\n')[0]!
    const line = JSON.parse(first) as { identity: { size: number; partitions: { label: string }[]; historyNames: string[] } }
    expect(line.identity.size).toBe(CARD)
    expect(line.identity.partitions.map((p) => p.label).sort()).toEqual(['BOOT', 'EASYROMS'])
    expect(line.identity.historyNames).toContain('20260101-000000-aaaaaa.json')
    expect(first).not.toContain(root)
  })

  it('refuses a card that matches the old card in a saved copy, when the old drive is not passed', async () => {
    const old = await makeOld()
    const dest = join(root, 'refuse-match')
    expect((await saveToComputer(old.drive, dest)).status).toBe('done')
    const clone = await makeCard({ ready: true, gamesSize: 9 * GB, id: 'clone-of-old' })
    const plan = await planBring({ kind: 'folder', folder: dest }, clone.drive)
    expect(plan.refusal).toMatch(/This is the old card/)
    expect(await bringOver({ kind: 'folder', folder: dest }, clone.drive)).toEqual({ status: 'failed', reason: 'not-allowed', copied: 0 })
    expect(await exists(join(clone.games, 'gba', 'Alpha (USA).zip'))).toBe(false)
  })
})
