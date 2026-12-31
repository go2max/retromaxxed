import { createHash } from 'node:crypto'
import { createWriteStream, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import * as yazl from 'yazl'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkBackup } from '../src/core/backup'
import { parseBundle, translateWith, type Bundle } from '../src/core/i18n'
import {
  BACKUP_FOLDER_UNREADABLE,
  checkWordsOf,
  EMPTY_WORDS,
  groupKept,
  NO_PLACE,
  PUT_BACK_LINE,
  plainValues,
  SAVES_FOLDER_UNREADABLE,
  type BackupFacts,
  type FolderFact,
  type Holder,
  type Words
} from '../src/core/kept-backups'
import { keptCheck, keptFolderOf, keptReport } from '../src/main/kept-backups'

// Paths are built with "/" (never path.join for a card path). Names avoid what Windows forbids.
const SIZE_FP = 'c9c7f801bc1f' // the sizes fingerprint of the two identical cards
const KEY_ONE = 'aaaaaaaa c9c7f801bc1f'
const KEY_TWO = 'bbbbbbbb c9c7f801bc1f'
const KEY_NEW = 'cccccccc 0a0b0c0d0e0f'

function backup(name: string, created: string, extra: Partial<BackupFacts> = {}): BackupFacts {
  return {
    name,
    created,
    bytes: 1000,
    complete: true,
    fingerprint: SIZE_FP,
    cardKey: null,
    cardName: null,
    cardSize: 64_000_000_000,
    ...extra
  }
}

/** The English text of a sentence from core, read from the shipped en.json: the words as they were before (#86). */
const EN: Bundle = parseBundle(readFileSync('data/locales/en.json', 'utf8')).bundle
function englishOf(w: Words): string {
  return translateWith('en', { en: EN }, w.key, plainValues(w.values, 'en'))
}

const holderOne: Holder = { id: '1111111111111111', name: 'Left handheld', fingerprint: SIZE_FP, cardKey: KEY_ONE }
const holderTwo: Holder = { id: '2222222222222222', name: 'Right handheld', fingerprint: SIZE_FP, cardKey: KEY_TWO }

describe('groups from the disk: a card that is not in My cards', () => {
  it('a dead card gets its own row, named from its own backup', () => {
    const b = backup('2026-12-20 10-00-00 Old card.zip', '2026-12-20T10:00:00.000Z', { cardKey: KEY_NEW, cardName: 'Old card' })
    const { rows, items } = groupKept([], [b], [])
    expect(rows).toHaveLength(1)
    expect(rows[0]?.kind).toBe('not-mine')
    expect(rows[0]?.heading.key).toBe('backups.headingNotMineSize')
    expect(englishOf(rows[0]!.heading)).toBe("A card that isn't in My cards, 64 GB")
    expect(rows[0]?.cardName).toBe('Old card')
    expect(rows[0]?.backups).toBe(1)
    expect(items.get(rows[0]!.id)?.[0]?.name).toBe(b.name)
  })

  it('a forgotten card (its record is gone) is shown the same way, not dropped', () => {
    const b = backup('2026-12-20 10-00-00 Gone.zip', '2026-12-20T10:00:00.000Z', { cardKey: KEY_NEW, cardName: 'Gone' })
    const { rows } = groupKept([holderOne], [b], [])
    // The remembered card has nothing kept, so it has no row; the backup of the card that is gone has one.
    expect(rows.map((r) => r.kind)).toEqual(['not-mine'])
    expect(rows[0]?.backups).toBe(1)
  })

  it('a card that was erased and written again (new key) gets its own row, and its old backups keep theirs', () => {
    const oldBackup = backup('old-key.zip', '2026-12-01T10:00:00.000Z', { cardKey: KEY_ONE })
    const newBackup = backup('new-key.zip', '2026-12-30T10:00:00.000Z', { cardKey: KEY_NEW, cardName: 'Erased and rewritten' })
    const { rows } = groupKept([holderOne], [oldBackup, newBackup], [])
    const mine = rows.find((r) => r.kind === 'mine')
    const own = rows.find((r) => r.kind === 'not-mine')
    expect(mine?.backups).toBe(1)
    expect(own?.backups).toBe(1)
    expect(rows.reduce((n, r) => n + r.backups, 0)).toBe(2)
  })
})

describe('groups from the disk: cards that look the same by size', () => {
  it('backups made before this version are shown once, in one "One of these cards" row', () => {
    const old1 = backup('old-1.zip', '2026-12-10T10:00:00.000Z')
    const old2 = backup('old-2.zip', '2026-12-11T10:00:00.000Z')
    const { rows, items } = groupKept([holderOne, holderTwo], [old1, old2], [])
    expect(rows).toHaveLength(1)
    const row = rows[0]!
    expect(row.kind).toBe('one-of')
    expect(row.heading).toEqual({ key: 'backups.headingOneOf', values: { names: 'Left handheld, Right handheld' } })
    expect(englishOf(row.heading)).toBe('One of these cards: Left handheld, Right handheld.')
    expect(row.problems.map((p) => p.key)).toEqual(['backups.problemOneOf'])
    expect(row.backups).toBe(2)
    expect(items.get(row.id)?.map((b) => b.name)).toEqual(['old-2.zip', 'old-1.zip'])
  })

  it('with new backups, each card gets exactly its own, and the old ones stay in the one group', () => {
    const old1 = backup('old-1.zip', '2026-12-10T10:00:00.000Z')
    const newOne = backup('new-one.zip', '2026-12-20T10:00:00.000Z', { cardKey: KEY_ONE })
    const newTwo = backup('new-two.zip', '2026-12-21T10:00:00.000Z', { cardKey: KEY_TWO })
    const { rows } = groupKept([holderOne, holderTwo], [old1, newOne, newTwo], [])
    const left = rows.find((r) => r.id === `r:${holderOne.id}`)
    const right = rows.find((r) => r.id === `r:${holderTwo.id}`)
    const shared = rows.find((r) => r.kind === 'one-of')
    expect(left?.items.length).toBe(1)
    expect(right?.items.length).toBe(1)
    expect(shared?.items.length).toBe(1)
    // Every backup is shown exactly once.
    expect(rows.reduce((n, r) => n + r.backups, 0)).toBe(3)
  })

  it('a single remembered card with the same size takes the old backups, as before', () => {
    const old1 = backup('old-1.zip', '2026-12-10T10:00:00.000Z')
    const { rows } = groupKept([holderOne], [old1], [])
    expect(rows).toHaveLength(1)
    expect(rows[0]?.kind).toBe('mine')
  })

  it('a backup with no size can match nothing and is not shown as any row', () => {
    const { rows } = groupKept([holderOne], [backup('x.zip', '2026-12-10T10:00:00.000Z', { fingerprint: null, cardKey: null })], [])
    expect(rows).toEqual([])
  })
})

describe('groups from the disk: saves folders', () => {
  it('kept saves of a card are added to its row, even when the card has no backup', () => {
    const folder: FolderFact = { key: KEY_ONE, fingerprint: SIZE_FP, cardName: 'Left', saves: 3, bytes: 900, unreadable: false }
    const { rows } = groupKept([holderOne], [], [folder])
    expect(rows).toHaveLength(1)
    expect(rows[0]?.saves).toBe(3)
    expect(rows[0]?.backups).toBe(0)
  })

  it('a saves folder that can\'t be read is shown on its row, with its sentence', () => {
    const folder: FolderFact = { key: KEY_NEW, fingerprint: null, cardName: 'Unknown', saves: 0, bytes: 0, unreadable: true }
    const { rows } = groupKept([], [], [folder])
    expect(rows).toHaveLength(1)
    expect(rows[0]?.problems.map((p) => p.key)).toEqual(['backups.problemSaves'])
  })
})

describe('the file on disk and the old reader', () => {
  let root = ''
  let vault = ''
  let cardsDir = ''

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'kept-backups-'))
    vault = `${root}/vault`
    cardsDir = `${root}/my-cards`
    await mkdir(vault, { recursive: true })
    await mkdir(cardsDir, { recursive: true })
  })

  afterAll(async () => {
    await rm(root, { recursive: true, force: true })
  })

  /** A backup zip as this version writes it: the manifest carries the card key, and an older reader ignores that field. */
  async function writeBackup(name: string, withKey: boolean): Promise<void> {
    const body = Buffer.from('save data for the old reader\n', 'utf8')
    const sha = createHash('sha256').update(body).digest('hex')
    const manifest = {
      version: 2,
      created: '2026-12-30T10:00:00.000Z',
      card: 'Dead handheld',
      ...(withKey ? { cardKey: KEY_NEW } : {}),
      cardSize: 64_000_000_000,
      partitions: [],
      files: [{ path: 'saves/gba/game.srm', size: body.length, sha256: sha }],
      missed: []
    }
    const zip = new yazl.ZipFile()
    zip.addBuffer(Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'), 'manifest.json')
    zip.addBuffer(body, 'saves/gba/game.srm')
    zip.end()
    await pipeline(zip.outputStream, createWriteStream(`${vault}/${name}`))
  }

  it('an old reader reads a new backup: the card key in the manifest is ignored and the check is good', async () => {
    await writeBackup('2026-12-30 10-00-00 Dead handheld.zip', true)
    expect(await checkBackup(vault, '2026-12-30 10-00-00 Dead handheld.zip')).toEqual({ status: 'good', files: 1 })
  })

  it('a dead card shows on the page with its backup, and that backup can be checked by its row', async () => {
    await writeBackup('2026-12-30 10-00-00 Dead handheld.zip', true)
    const report = await keptReport(cardsDir, vault)
    const row = report.rows.find((r) => r.kind === 'not-mine')
    expect(englishOf(row!.heading)).toBe("A card that isn't in My cards, 64 GB")
    expect(row?.cardName).toBe('Dead handheld')
    const checked = await keptCheck(cardsDir, vault, row!.id, 0, {})
    expect(checked?.result).toEqual({ status: 'good', files: 1 })
    const words = checkWordsOf(checked!.result)
    expect(words.key).toBe('backups.checkGood')
    expect(englishOf(words)).toBe('Checked: the one file in it matches its list.')
  })

  it('an old backup (no card key) of a card not in My cards is shown too, named from its manifest', async () => {
    await writeBackup('2026-12-29 10-00-00 Dead handheld.zip', false)
    const report = await keptReport(cardsDir, vault)
    expect(report.rows.some((r) => r.kind === 'not-mine' && r.backups >= 1)).toBe(true)
  })

  it('an invented row id is refused, and no folder opens for it', async () => {
    expect(await keptCheck(cardsDir, vault, 'k:not-a-row', 0, {})).toBeNull()
    expect(await keptFolderOf(cardsDir, vault, 'k:not-a-row')).toBeNull()
  })

  it('says the place is not ready, and lists nothing', async () => {
    const report = await keptReport(cardsDir, null)
    expect(report.noPlace).toBe(true)
    expect(report.notes).toEqual([NO_PLACE])
  })

  it('a backup folder that is a file is said so, not shown as empty', async () => {
    const notAFolder = `${root}/not-a-folder`
    await writeFile(notAFolder, 'x')
    const report = await keptReport(cardsDir, notAFolder)
    expect(report.notes).toContain(BACKUP_FOLDER_UNREADABLE)
    expect(report.notes).not.toContain(EMPTY_WORDS.sentence)
  })

  it('a saves folder that is not a folder is said so', async () => {
    const trap = `${root}/saves-trap`
    await mkdir(trap, { recursive: true })
    await writeFile(`${trap}/saves`, 'not a folder')
    const report = await keptReport(cardsDir, trap)
    expect(report.notes).toContain(SAVES_FOLDER_UNREADABLE)
  })

  it('an empty place is one sentence with a way to start', async () => {
    const empty = `${root}/empty-vault`
    await mkdir(empty, { recursive: true })
    const report = await keptReport(cardsDir, empty)
    expect(report.rows).toEqual([])
    expect(report.notes).toEqual([])
    expect(englishOf(EMPTY_WORDS.how)).toMatch(/first backup/)
  })
})

describe('the words for the window (#86)', () => {
  it('core gives keys and values, and each key exists in en.json', () => {
    for (const w of [NO_PLACE, BACKUP_FOLDER_UNREADABLE, SAVES_FOLDER_UNREADABLE, PUT_BACK_LINE, EMPTY_WORDS.sentence, EMPTY_WORDS.how]) {
      expect(EN[w.key]).toBeTypeOf('string')
    }
  })

  it('the English words are as they were before the move', () => {
    expect(englishOf(PUT_BACK_LINE)).toBe(
      'To get saves back, put any card in, open it, press Backup, then Put saves back. Start-up files belong to one card, so for a card of another size the app asks a second time.'
    )
    expect(englishOf(PUT_BACK_LINE).split('. ').length).toBe(2)
    expect(englishOf(PUT_BACK_LINE)).toMatch(/put any card in, open it, press Backup, then Put saves back/)
    expect(englishOf(PUT_BACK_LINE)).not.toMatch(/put the card in/)
    expect(englishOf(EMPTY_WORDS.sentence)).toBe('Nothing is backed up or kept on this computer yet.')
    expect(englishOf(NO_PLACE)).toBe("The backup place isn't ready on this computer, so backups and kept saves can't be read.")
    expect(englishOf(checkWordsOf({ status: 'good', files: 3 }))).toBe('Checked: all 3 files match their list.')
    expect(englishOf(checkWordsOf({ status: 'damaged', problems: [] }))).toBe("Damaged: some files don't match their list.")
  })
})
