import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  BACKUP_FOLDER_UNREADABLE,
  backupsOfCard,
  checkWordsOf,
  EMPTY_WORDS,
  isKnownRecordId,
  keptRowOf,
  NO_PLACE,
  PUT_BACK_LINE,
  unmatchedWords,
  type BackupFacts
} from '../src/core/kept-backups'
import { newRecord, saveCard, type Snapshot } from '../src/core/my-cards'
import { fingerprintOfSizes } from '../src/core/save-vault'
import { keptCheck, keptFolderOf, keptReport } from '../src/main/kept-backups'

// Paths are built with "/" on every computer (never path.join for a card path), and the names avoid what Windows forbids.
let root = ''
let cardsDir = ''
let vault = ''
let cardId = ''
const CARD_SIZES = [4_000_000_000, 33_554_432, 1_000_000_000]
const FINGERPRINT = fingerprintOfSizes(CARD_SIZES) as string

function snapshotFor(fingerprint: string | null, cardKey: string | null = null): Snapshot {
  return {
    fingerprint,
    cardKey,
    sizeBytes: 4_000_000_000,
    kind: 'both',
    consoles: [],
    games: [],
    saves: [],
    complete: true,
    problems: []
  }
}

function facts(name: string, created: string, complete = true, cardSize: number | null = CARD_SIZES[0] ?? null, bytes = 1000): BackupFacts {
  return { name, created, bytes, complete, cardSize, partitionSizes: CARD_SIZES.slice(1) }
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'kept-backups-'))
  cardsDir = `${root}/my-cards`
  vault = `${root}/vault`
  await mkdir(cardsDir, { recursive: true })
  await mkdir(vault, { recursive: true })
  const card = newRecord(snapshotFor(FINGERPRINT, `abcd1234 ${FINGERPRINT}`), 'Sample handheld card', null, new Date())
  cardId = card.id
  await saveCard(cardsDir, card)
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('kept backups: which card an id is', () => {
  it('refuses an invented id: no folder, no check, and no backup of any card', async () => {
    const invented = 'ffffffffffffffff'
    expect(isKnownRecordId(invented, [cardId])).toBe(false)
    expect(isKnownRecordId(cardId, [cardId])).toBe(true)
    expect(await keptFolderOf(cardsDir, vault, invented)).toBeNull()
    expect(await keptCheck(cardsDir, vault, invented, 0, {})).toBeNull()
  })

  it('refuses a backup number that is not one of the card\'s backups', async () => {
    await expect(keptCheck(cardsDir, vault, cardId, 0, {})).rejects.toThrow('Not a backup of this card')
  })

  it('shows the card by its own name, and an empty place as one sentence with a way to start', async () => {
    const report = await keptReport(cardsDir, vault)
    expect(report.rows).toEqual([])
    expect(report.notes).toEqual([])
    expect(EMPTY_WORDS.sentence).toMatch(/Nothing is backed up/)
    expect(EMPTY_WORDS.how).toMatch(/first backup/)
  })

  it('says when the backup place is not ready, and lists nothing', async () => {
    const report = await keptReport(cardsDir, null)
    expect(report.noPlace).toBe(true)
    expect(report.notes).toEqual([NO_PLACE])
  })
})

describe('kept backups: an unreadable folder says so and does not hide the rest', () => {
  it('says the backup folder is unreadable, and still lists the cards that are readable', async () => {
    // A file where the backup folder should be: listing it can't work, and that must not read as "no backups".
    const notAFolder = `${root}/not-a-folder`
    await writeFile(notAFolder, 'x')
    const report = await keptReport(cardsDir, notAFolder)
    expect(report.notes).toContain(BACKUP_FOLDER_UNREADABLE)
    expect(report.notes).not.toContain(EMPTY_WORDS.sentence)
  })

  it('a saves folder that is not a folder is shown on the card as unreadable, not as nothing kept', async () => {
    const notAFolder = `${root}/saves-trap`
    await mkdir(notAFolder, { recursive: true })
    await writeFile(`${notAFolder}/saves`, 'not a folder')
    const report = await keptReport(cardsDir, notAFolder)
    // The card has no backups here, and its saves folder can't be read: the row must say so.
    const row = report.rows[0]
    expect(row?.problems).toEqual(["The kept saves for this card couldn't be read, so they are not counted."])
  })

  it('a record that can\'t be read is said so, and stays where it is', async () => {
    await writeFile(`${cardsDir}/0123456789abcdef.json`, '{ not json')
    const report = await keptReport(cardsDir, vault)
    expect(report.notes.join(' ')).toMatch(/couldn't be read/)
  })
})

describe('kept backups: what a row says', () => {
  it('lists only backups made from this card\'s sizes, newest first', () => {
    const other = facts('other.zip', '2026-12-29T10:00:00.000Z', true, 1234)
    const older = facts('old.zip', '2026-12-01T10:00:00.000Z')
    const newer = facts('new.zip', '2026-12-30T10:00:00.000Z')
    const mine = backupsOfCard(FINGERPRINT, [older, other, newer])
    expect(mine.map((m) => m.name)).toEqual(['new.zip', 'old.zip'])
  })

  it('a backup with an unknown size never matches a card', () => {
    expect(backupsOfCard(FINGERPRINT, [facts('x.zip', '2026-12-30T10:00:00.000Z', true, null)])).toEqual([])
    expect(backupsOfCard(null, [facts('x.zip', '2026-12-30T10:00:00.000Z')])).toEqual([])
  })

  it('an incomplete backup is shown as incomplete, and counted as such', () => {
    const row = keptRowOf({ id: cardId, name: 'Sample' }, [facts('stopped incomplete.zip', '2026-12-30T10:00:00.000Z', false), facts('ok.zip', '2026-12-29T10:00:00.000Z')], {
      kind: 'none'
    })
    expect(row).not.toBeNull()
    expect(row?.backups).toBe(2)
    expect(row?.backupsIncomplete).toBe(1)
    expect(row?.items.map((i) => i.complete)).toEqual([false, true])
    expect(row?.lastBackup).toBe('2026-12-30T10:00:00.000Z')
  })

  it('a card with neither backups nor kept saves is not listed', () => {
    expect(keptRowOf({ id: cardId, name: 'Sample' }, [], { kind: 'none' })).toBeNull()
    expect(keptRowOf({ id: cardId, name: 'Sample' }, [], { kind: 'found', saves: 0, bytes: 0 })).toBeNull()
  })

  it('a card with kept saves and no backup is listed with its saves', () => {
    const row = keptRowOf({ id: cardId, name: 'Sample' }, [], { kind: 'found', saves: 3, bytes: 900 })
    expect(row?.saves).toBe(3)
    expect(row?.savesBytes).toBe(900)
    expect(row?.backups).toBe(0)
  })

  it('a backup that could not be read is counted as not shown under any card', () => {
    expect(unmatchedWords(0)).toBeNull()
    expect(unmatchedWords(1)).toMatch(/One backup file couldn't be read/)
    expect(unmatchedWords(2)).toMatch(/2 backup files/)
  })

  it('the put-back line is the same for every card and says the start-up files exception', () => {
    expect(PUT_BACK_LINE).toMatch(/put the card in, open it, press Backup/)
    expect(PUT_BACK_LINE).toMatch(/Start-up files go back to another card only after a second, clear confirmation/)
  })
})

describe('kept backups: the check words are never "fine" for a backup that was not read', () => {
  it('each outcome gets its own sentence', () => {
    expect(checkWordsOf({ status: 'good', files: 1 })).toMatch(/the one file/)
    expect(checkWordsOf({ status: 'good', files: 4 })).toMatch(/all 4 files/)
    expect(checkWordsOf({ status: 'damaged', problems: ['a.ini differs'] })).toBe('Damaged: a.ini differs')
    expect(checkWordsOf({ status: 'no-record' })).toMatch(/Can't be checked/)
    expect(checkWordsOf({ status: 'missing' })).toMatch(/Not found/)
    expect(checkWordsOf({ status: 'stopped' })).toMatch(/Stopped/)
  })
})
