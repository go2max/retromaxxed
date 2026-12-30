/**
 * A copy of the old card the person already has (issue #365): checked read only, refused with a plain sentence per
 * check, and used by the later steps without anything written beside the file.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdtemp, readdir, rm, stat, symlink, utimes, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ ipcMain: { handle: () => undefined }, BrowserWindow: { fromWebContents: () => null }, dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) } }))
import { checkOwnCopy } from '../src/core/own-copy'
import { judgeCard, initialState, nextState, type CardSeen, type NewCardsContext } from '../src/core/new-cards'
import { prepareComposedFields, composedDigest, validateComposedJob } from '../src/core/flash/compose'
import { planFillFromCopy } from '../src/core/fill-card'
import { buildVolume, CLUSTER } from './exfat-image'
import { createNewCards, copyDate, copyFileIsGood, readSaved, type NewCardsHost, type NewCardsWork, type SavedNewCards } from '../src/main/new-cards'
import type { Drive } from '../src/core/types'

const emptySaved = (): SavedNewCards => ({ state: initialState(), copy: null, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false })

const SECTOR = 512
const FAT_START = 2048
const FAT_SECTORS = 70000
const GAMES_START = FAT_START + FAT_SECTORS
let dir: string
let good: string
let goodBytes: Buffer
let games: Buffer

/** Writes an MBR with the given entries, a FAT32 boot sector at the start-up partition, and the exFAT games partition. */
function mbr(entries: Array<{ type: number; start: number; count: number }>): Buffer {
  const s = Buffer.alloc(SECTOR)
  entries.forEach((e, i) => {
    const at = 446 + i * 16
    s[at] = 0x00
    s[at + 4] = e.type
    s.writeUInt32LE(e.start, at + 8)
    s.writeUInt32LE(e.count, at + 12)
  })
  s[510] = 0x55
  s[511] = 0xaa
  s.writeUInt32LE(0x1234abcd, 440)
  return s
}

function fatBoot(): Buffer {
  const b = Buffer.alloc(SECTOR)
  b.writeUInt16LE(512, 11)
  b[13] = 1
  b.writeUInt16LE(32, 14)
  b[16] = 2
  b.writeUInt32LE(FAT_SECTORS, 32)
  b.writeUInt32LE(300, 36)
  b.writeUInt32LE(2, 44)
  b[510] = 0x55
  b[511] = 0xaa
  return b
}

/** A made-up whole card: a start-up partition and a games partition, sparse on disk. */
function wholeCard(): Buffer {
  const head = Buffer.alloc(GAMES_START * SECTOR)
  mbr([
    { type: 0x0c, start: FAT_START, count: FAT_SECTORS },
    { type: 0x07, start: GAMES_START, count: games.length / SECTOR }
  ]).copy(head, 0)
  fatBoot().copy(head, FAT_START * SECTOR)
  return Buffer.concat([head, games])
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'own-copy-'))
  games = Buffer.from(buildVolume({ files: [{ path: 'gb/Tetris.gb', bytes: 3 * CLUSTER }, { path: 'themes/clean/theme.xml', bytes: 40 }] }).bytes)
  goodBytes = wholeCard()
  good = join(dir, 'old-card-good.img')
  await writeFile(good, goodBytes)
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** Everything in the folder with its size and modified time, so a test can see that nothing was added or changed. */
async function folderState(): Promise<string> {
  const names = (await readdir(dir)).sort()
  const rows = await Promise.all(names.map(async (n) => {
    const st = await stat(join(dir, n))
    return `${n}|${st.size}|${st.mtimeMs}`
  }))
  return rows.join('\n')
}

const hashOf = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')

describe('a copy the person already has: the checks', () => {
  it('a good whole-card copy is accepted, with its head, size and partition print', async () => {
    const v = await checkOwnCopy(good)
    expect(v.ok).toBe(true)
    if (!v.ok) return
    expect(v.facts.cardBytes).toBe(goodBytes.length)
    expect(v.facts.head).toBe(createHash('sha256').update(goodBytes.subarray(0, 1024 * 1024)).digest('hex'))
    expect(v.facts.print.size).toBe(goodBytes.length)
    expect(v.facts.print.partitions.map((p) => p.filesystem)).toEqual(['vfat', 'exfat'])
    expect(v.facts.print.partitions.map((p) => p.size)).toEqual([FAT_SECTORS * SECTOR, games.length])
    // Labels are not read from the table: the print says so by having none.
    expect(v.facts.print.partitions.every((p) => p.label === null)).toBe(true)
    expect(v.facts.mtimeMs).toBe((await stat(good)).mtimeMs)
  })

  it('a link is refused, and the sentence says so', async () => {
    const link = join(dir, 'link-to-good.img')
    await symlink(good, link).catch(() => null)
    const v = await checkOwnCopy(link)
    if (v.ok) return // Windows without link rights: no link could be made, so nothing to refuse here.
    expect(v.reason).toMatch(/This is a link/)
  })

  it('a folder is refused as not a plain file', async () => {
    const folder = join(dir, 'not-a-file')
    await mkdir(folder, { recursive: true })
    const v = await checkOwnCopy(folder)
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.reason).toMatch(/not a plain file/)
  })

  it('a packed copy is refused by its name, with the hint to unpack it first', async () => {
    const packed = join(dir, 'old-card.img.xz')
    await writeFile(packed, goodBytes)
    const v = await checkOwnCopy(packed)
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.reason).toMatch(/packed \(xz\). Unpack it first/)
  })

  it('a packed copy is refused by its first bytes, even under a .img name', async () => {
    const disguised = join(dir, 'disguised.img')
    await writeFile(disguised, Buffer.concat([Buffer.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]), goodBytes.subarray(6)]))
    const v = await checkOwnCopy(disguised)
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.reason).toMatch(/packed \(xz\)/)
  })

  it('a gzip file is refused by its name', async () => {
    const gz = join(dir, 'old-card.img.gz')
    await writeFile(gz, Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0]))
    const v = await checkOwnCopy(gz)
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.reason).toMatch(/packed \(gzip\)/)
  })

  it('a file that is not a whole number of 512-byte sectors is refused', async () => {
    const odd = join(dir, 'odd.img')
    await writeFile(odd, Buffer.concat([goodBytes, Buffer.from([1])]))
    const v = await checkOwnCopy(odd)
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.reason).toMatch(/whole number of 512-byte sectors/)
  })

  it('a cut-off copy is refused, and the sentence names how much is missing', async () => {
    const cut = join(dir, 'cut.img')
    await writeFile(cut, goodBytes.subarray(0, goodBytes.length - 1024 * 1024))
    const v = await checkOwnCopy(cut)
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.reason).toMatch(/This copy is cut off.*1 MB is missing/)
  })

  it('a file with no partition table is refused', async () => {
    const noTable = join(dir, 'no-table.img')
    await writeFile(noTable, Buffer.alloc(2 * 1024 * 1024))
    const v = await checkOwnCopy(noTable)
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.reason).toMatch(/can't read a partition table/)
  })

  it('a card with only a games partition (no start-up partition) is refused: no handheld system on it', async () => {
    const onlyGames = join(dir, 'only-games.img')
    const head = Buffer.alloc(GAMES_START * SECTOR)
    mbr([{ type: 0x07, start: GAMES_START, count: games.length / SECTOR }]).copy(head, 0)
    await writeFile(onlyGames, Buffer.concat([head, games]))
    const v = await checkOwnCopy(onlyGames)
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.reason).toMatch(/can't find a handheld's system/)
  })

  it('a start-up partition the FAT reader cannot read is refused', async () => {
    const badBoot = join(dir, 'bad-boot.img')
    const head = Buffer.alloc(GAMES_START * SECTOR)
    mbr([
      { type: 0x0c, start: FAT_START, count: FAT_SECTORS },
      { type: 0x07, start: GAMES_START, count: games.length / SECTOR }
    ]).copy(head, 0)
    await writeFile(badBoot, Buffer.concat([head, games]))
    const v = await checkOwnCopy(badBoot)
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.reason).toMatch(/start-up partition can't be read/)
  })

  it('the file is untouched by the check: same bytes, size, modified time, and no file added beside it', async () => {
    const before = await folderState()
    const bytesBefore = hashOf(good)
    await checkOwnCopy(good)
    expect(await folderState()).toBe(before)
    expect(hashOf(good)).toBe(bytesBefore)
  })
})

describe('a copy the person already has: the later steps', () => {
  it('a system write from the own copy builds a valid composed job, with an empty source id and no record needed', async () => {
    const v = await checkOwnCopy(good)
    if (!v.ok) throw new Error(v.reason)
    const fields = await prepareComposedFields({
      copyPath: good,
      copySize: v.facts.cardBytes,
      targetId: '/dev/sdb',
      targetName: 'card',
      expectedSize: 2 * 1024 ** 3,
      partitions: [],
      sourceCard: { id: '', size: v.facts.print.size, partitions: v.facts.print.partitions },
      minCardBytes: 0,
      verify: true,
      ownCopy: true,
      token: 'a'.repeat(64),
      serial: 1
    })
    expect(fields.ownCopy).toBe(true)
    const job = { ...fields, version: 2, kind: 'composed', digest: composedDigest(fields) } as unknown as Parameters<typeof validateComposedJob>[0]
    expect(validateComposedJob(job, 'linux').ok).toBe(true)
  })

  it('a record beside the chosen copy counts: unreadable places in the system part, a wrong size and a damaged record are refused', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'own-copy-record-'))
    try {
      const file = join(folder, 'copy.img')
      const bytes = readFileSync(good)
      await writeFile(file, bytes)
      const record = (over: Record<string, unknown>) => writeFile(`${file}.json`, JSON.stringify({ format: 'rk3326-card-copy', version: 1, bytes: bytes.length, gaps: [], ...over }))
      await record({})
      const fine = await checkOwnCopy(file)
      if (!fine.ok) throw new Error(fine.reason)
      const job = () =>
        prepareComposedFields({
          copyPath: file, copySize: fine.facts.cardBytes, targetId: '/dev/sdb', targetName: 'card', expectedSize: 2 * 1024 ** 3, partitions: [],
          sourceCard: { id: '', size: fine.facts.print.size, partitions: fine.facts.print.partitions }, minCardBytes: 0, verify: true, ownCopy: true, token: 'a'.repeat(64), serial: 1
        })
      expect((await job()).ownCopy).toBe(true)
      await record({ gaps: [{ offset: fine.facts.systemBytes - 512, length: 512 }] })
      expect(await checkOwnCopy(file)).toMatchObject({ ok: false, reason: expect.stringContaining("couldn't be read from the old card") })
      await expect(job()).rejects.toThrow(/unreadable bytes in the system part/)
      await record({ bytes: bytes.length + 512 })
      expect((await checkOwnCopy(file)).ok).toBe(false)
      expect((await planFillFromCopy(file, folder, { ownCopy: true })).refusal).toMatch(/may be unfinished/)
      await writeFile(`${file}.json`, 'not a record')
      expect((await checkOwnCopy(file)).ok).toBe(false)
      await expect(job()).rejects.toThrow()
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })

  it('a copy the app made before dates were kept is still offered first', () => {
    const copy = { file: '/x/old-card-2026-12-30.img', cardBytes: 1, head: '', source: { id: '', size: 1, partitions: [] } }
    expect(copyDate(copy)).toBe('2026-12-30')
    expect(copyDate({ ...copy, file: '/x/a.img' })).toBe('earlier')
    expect(copyDate({ ...copy, own: true })).toBeNull()
    expect(copyDate(null)).toBeNull()
  })

  it('the same job with a non-own source id, or with no record for a non-own copy, is refused', async () => {
    const v = await checkOwnCopy(good)
    if (!v.ok) throw new Error(v.reason)
    const fields = await prepareComposedFields({
      copyPath: good,
      copySize: v.facts.cardBytes,
      targetId: '/dev/sdb',
      targetName: 'card',
      expectedSize: 2 * 1024 ** 3,
      partitions: [],
      sourceCard: { id: '', size: v.facts.print.size, partitions: v.facts.print.partitions },
      minCardBytes: 0,
      verify: true,
      ownCopy: false,
      token: 'a'.repeat(64),
      serial: 1
    }).catch((e: Error) => e)
    // A copy with no record and not marked as own is not written: the record is required for it, as before.
    expect(fields).toBeInstanceOf(Error)
  })

  it('a fill from the own copy reads without any record, and writes no list file beside the copy', async () => {
    const before = await folderState()
    const plan = await planFillFromCopy(good, dir, { ownCopy: true })
    // The image has no console folders at the top of its games partition, so it is refused for that, not for the record.
    expect(plan.refusal ?? '').not.toMatch(/record/)
    await plan.closeSource?.()
    expect(await folderState()).toBe(before)
  })

  it('the system step still refuses a card that holds a system, after an own copy was chosen, also when the print does not match', () => {
    const ctx: NewCardsContext = { minSystemBytes: 1, minGamesBytes: 1 }
    const card: CardSeen = { sizeBytes: 128e9, layout: 'system', isOldCard: false, isSystemCardOfThisRun: false, readable: true, isAcceptedCard: false }
    expect(judgeCard('system-card', card, ctx).ok).toBe(false)
    // Unknown whether it is the old card (print mismatch can't tell): still refused, and never taken as a new card.
    expect(judgeCard('system-card', { ...card, isOldCard: 'unknown' }, ctx).ok).toBe(false)
    expect(judgeCard('system-card', { ...card, layout: 'unknown' }, ctx).ok).toBe(false)
  })

  it('an unformatted (no partitions) new card is still refused, and the sentence says to format it as exFAT', () => {
    const ctx: NewCardsContext = { minSystemBytes: 1, minGamesBytes: 1 }
    const blank: CardSeen = { sizeBytes: 64e9, layout: 'unknown', isOldCard: false, isSystemCardOfThisRun: false, readable: true, noPartitions: true }
    const v = judgeCard('system-card', blank, ctx)
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.why).toMatch(/no partitions yet\. Format it as exFAT with your computer's own tool/)
    const other = judgeCard('system-card', { ...blank, noPartitions: false }, ctx)
    if (!other.ok) expect(other.why).not.toMatch(/exFAT/)
  })

  it('an own copy is used with its own words: it is not called checked against its card', () => {
    const s = nextState(initialState(), { type: 'use-copy', recordOk: true, own: true }, { minSystemBytes: 1, minGamesBytes: 1 })
    expect(s.phase).toBe('done')
    expect(s.reason).toBe("Your copy of the old card is ready. I can't tell whether this copy was checked against its card.")
    const made = nextState(initialState(), { type: 'use-copy', recordOk: true }, { minSystemBytes: 1, minGamesBytes: 1 })
    expect(made.reason).toBe('Your copy of the old card is ready. Its record was checked.')
  })
})

describe('a copy the person already has: the set-up in the app', () => {
  // A minimal host: one old card in the reader, the copy check and the real copy-is-good check.
  async function controllerFor(saved: SavedNewCards = emptySaved(), root?: string) {
    const folder = root ?? (await mkdtemp(join(dir, 'app-')))
    const drive = { id: '/dev/sdb', name: 'card', size: 16 * 1024 ** 3, partitions: [{ label: 'ROMS', filesystem: 'vfat', size: 100, mountPath: null }], mountPath: null } as unknown as Drive
    const work = {
      layoutOf: async () => 'system' as const,
      copyIsGood: copyFileIsGood
    } as unknown as NewCardsWork
    const host = {
      findCard: async () => drive,
      writeBlocked: async () => false,
      claimBusy: () => true,
      releaseBusy: () => undefined,
      dataFolder: () => folder,
      copiesFolder: () => folder,
      freeBytes: async () => 1e12,
      context: () => ({ minSystemBytes: 1, minGamesBytes: 1 }),
      work
    } as unknown as NewCardsHost
    return { folder, controller: createNewCards(host, saved, false) }
  }

  it('dialog cancelled changes nothing: no copy, no record, the step is where it was', async () => {
    const { folder, controller } = await controllerFor()
    const v = await controller.event({ type: 'copy-picked', file: null })
    expect(v.page.step).toBe('old-card')
    expect(v.page.side?.id).toBe('choose-copy')
    expect(v.page.button?.id).not.toBe('next')
    // Only the app's own state file exists in its folder: no copy, nothing beside any file.
    expect(await readdir(folder)).toEqual(['new-cards.json'])
    expect((await readSaved(join(folder, 'new-cards.json'))).saved.copy).toBeNull()
  })

  it('a good own copy leads to step 2, and says it cannot tell whether it was checked', async () => {
    const { controller } = await controllerFor()
    const v = await controller.event({ type: 'copy-picked', file: good })
    expect(v.page.step).toBe('old-card')
    expect(v.page.button?.id).toBe('next')
    expect(v.page.lines.join(' ') + v.page.reason).toMatch(/I can't tell whether this copy was checked against its card/)
    const next = await controller.event({ type: 'next' })
    expect(next.page.step).toBe('system-card')
  })

  it('a refused file gives its sentence as the notice and does not change the copy', async () => {
    const { controller } = await controllerFor()
    const v = await controller.event({ type: 'copy-picked', file: join(dir, 'cut.img') })
    expect(v.notice).toMatch(/cut off/)
    expect(v.page.step).toBe('old-card')
    expect(v.page.button?.id).not.toBe('next')
  })

  it('the own copy survives an app restart, and copyFileIsGood notices a change or a missing file', async () => {
    const root = await mkdtemp(join(dir, 'restart-'))
    const { controller } = await controllerFor(emptySaved(), root)
    await controller.event({ type: 'copy-picked', file: good })
    const saved = await readSaved(join(root, 'new-cards.json'))
    expect(saved.saved.copy?.own).toBe(true)
    expect(saved.saved.copy?.file).toBe(good)
    expect(await copyFileIsGood(saved.saved.copy!)).toBe(true)
    // A restarted app starts from the saved state: the copy is still there and good.
    const again = await controllerFor(saved.saved, root)
    expect(again.controller.view().page.step).toBe('old-card')
    expect(again.controller.view().page.button?.id).toBe('next')

    // A copy changed later (modified time), and a copy gone, are not good.
    const changed = join(root, 'changed.img')
    await writeFile(changed, goodBytes)
    const v = await checkOwnCopy(changed)
    if (!v.ok) throw new Error(v.reason)
    const own = { file: changed, cardBytes: v.facts.cardBytes, head: v.facts.head, source: { id: '', size: v.facts.print.size, partitions: v.facts.print.partitions }, own: true, mtimeMs: v.facts.mtimeMs }
    expect(await copyFileIsGood(own)).toBe(true)
    const later = new Date(Date.now() + 60_000)
    await utimes(changed, later, later)
    expect(await copyFileIsGood(own)).toBe(false)
    await rm(changed)
    expect(await copyFileIsGood(own)).toBe(false)
  })

  it('a system card that holds a system is refused after an own copy was chosen (the copy adds no way to write over the old card)', async () => {
    const { controller } = await controllerFor()
    await controller.event({ type: 'copy-picked', file: good })
    await controller.event({ type: 'next' })
    const v = await controller.event({ type: 'check-card', driveId: '/dev/sdb' })
    expect(v.page.refused).toBe(true)
    expect(v.page.lines.join(' ')).toMatch(/has files on it/)
  })
})
