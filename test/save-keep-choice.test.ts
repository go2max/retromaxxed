import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { markTold, parseRecords, readRecords, recordKeepRun, setCopyOff } from '../src/core/save-keep-choice'
import { keptSentence, lastRunSentence, missingSentence, noRoomSentence, unreadableSentence, KEEP_NOTICE } from '../src/core/keep-copy-words'

const FP = 'abcdef012345'
const FP2 = '0123456789ab'

describe('keep-a-copy settings', () => {
  let dir: string
  let file: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'keep-choice-'))
    file = join(dir, 'save-keep-choices.json')
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('no file means copying is on for every card (no record)', async () => {
    expect((await readRecords(file)).size).toBe(0)
  })

  it('turning copying off for a card is kept after a restart, and can be turned on again', async () => {
    await setCopyOff(file, FP, true)
    expect((await readRecords(file)).get(FP)?.off).toBe(true)
    await setCopyOff(file, FP, false)
    expect((await readRecords(file)).get(FP)?.off).toBe(false)
  })

  it('an "off" pressed while a copy run ends is not lost', async () => {
    await Promise.all([setCopyOff(file, FP, true), recordKeepRun(file, FP, '2026-12-28T10:00:00Z', 3), markTold(file, FP), setCopyOff(file, FP2, true)])
    const records = await readRecords(file)
    expect(records.get(FP)).toMatchObject({ off: true, told: true, lastAdded: 3 })
    expect(records.get(FP2)?.off).toBe(true)
  })

  it('keeps two cards apart by fingerprint only', async () => {
    await setCopyOff(file, FP, true)
    const both = await readRecords(file)
    expect(both.get(FP)?.off).toBe(true)
    expect(both.get(FP2)).toBeUndefined()
  })

  it('refuses a name that is not a fingerprint', async () => {
    await expect(setCopyOff(file, '../etc/passwd', true)).rejects.toThrow('Unknown card')
  })

  it('records the one-time line as shown, so it does not come back', async () => {
    await markTold(file, FP)
    expect((await readRecords(file)).get(FP)?.told).toBe(true)
  })

  it('records the last run and keeps the other settings', async () => {
    await setCopyOff(file, FP, true)
    await recordKeepRun(file, FP, '2026-12-29T10:00:00.000Z', 4)
    expect((await readRecords(file)).get(FP)).toEqual({ off: true, told: false, lastAt: '2026-12-29T10:00:00.000Z', lastAdded: 4 })
  })

  it('moves a damaged file aside, never deletes it, and counts as none', async () => {
    await writeFile(file, '{ not json', 'utf8')
    expect((await readRecords(file)).size).toBe(0)
    const names = await readdir(dir)
    expect(names.some((n) => n.startsWith('save-keep-choices.json.damaged-'))).toBe(true)
    expect(names).not.toContain('save-keep-choices.json')
  })

  it('rejects a file with a wrong format, and a value that is not a yes or no', () => {
    expect(parseRecords(JSON.stringify({ format: 1, cards: {} }))).toBeNull()
    expect(parseRecords(JSON.stringify({ format: 2, cards: { [FP]: { off: 'maybe', told: false } } }))).toBeNull()
  })

  it('leaves no temporary file behind after a write', async () => {
    await setCopyOff(file, FP, true)
    expect((await readdir(dir)).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })
})

describe('keep-a-copy sentences', () => {
  it('says nothing when nothing new was kept', () => {
    expect(keptSentence(0)).toBeNull()
    expect(unreadableSentence(0)).toBeNull()
    expect(missingSentence(0)).toBeNull()
  })

  it('says how many new saves were kept', () => {
    expect(keptSentence(4)).toBe('Kept 4 new saves.')
    expect(keptSentence(1)).toBe('Kept 1 new save.')
  })

  it('says how many could not be read', () => {
    expect(unreadableSentence(2)).toContain('2 saves on this card couldn')
  })

  it('says a missing save is safe in the copies, and never implies removal', () => {
    expect(missingSentence(3)).toBe('3 saves from last time are missing on this card. The copies are safe here.')
  })

  it('says how much room is needed, and that nothing was written', () => {
    expect(noRoomSentence(3 * 1024 * 1024 + 1)).toContain('About 4 MB more is needed. Nothing was written.')
  })

  it('shows the one calm line in plain words', () => {
    expect(KEEP_NOTICE).toBe("This app keeps a copy of this card's saves on this computer.")
  })

  it('shows the last run when there is one', () => {
    expect(lastRunSentence(null, null)).toBeNull()
    expect(lastRunSentence('not a date', 2)).toBeNull()
    expect(lastRunSentence('2026-12-29T10:00:00.000Z', 2)).toContain('2 new saves then')
  })
})
