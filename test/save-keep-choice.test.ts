import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseChoices, readChoices, recordKeepRun, setKeepChoice, serialiseChoices } from '../src/core/save-keep-choice'
import { keptSentence, lastRunSentence, missingSentence, unreadableSentence } from '../src/core/keep-copy-words'

const FP = 'abcdef012345'
const FP2 = '0123456789ab'

describe('keep-a-copy choices', () => {
  let dir: string
  let file: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'keep-choice-'))
    file = join(dir, 'save-keep-choices.json')
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('missing file means no choices', async () => {
    expect((await readChoices(file)).size).toBe(0)
  })

  it('stores a yes and reads it back after a restart', async () => {
    await setKeepChoice(file, FP, 'yes')
    const again = await readChoices(file)
    expect(again.get(FP)?.choice).toBe('yes')
  })

  it('keeps two cards apart by fingerprint only', async () => {
    await setKeepChoice(file, FP, 'yes')
    await setKeepChoice(file, FP2, 'off')
    const both = await readChoices(file)
    expect(both.get(FP)?.choice).toBe('yes')
    expect(both.get(FP2)?.choice).toBe('off')
  })

  it('refuses a name that is not a fingerprint', async () => {
    await expect(setKeepChoice(file, '../etc/passwd', 'yes')).rejects.toThrow('Unknown card')
  })

  it('records the last run and keeps the choice', async () => {
    await setKeepChoice(file, FP, 'yes')
    await recordKeepRun(file, FP, '2026-12-29T10:00:00.000Z', 4)
    const record = (await readChoices(file)).get(FP)
    expect(record).toEqual({ choice: 'yes', lastAt: '2026-12-29T10:00:00.000Z', lastAdded: 4 })
  })

  it('does not record a run for a card with no choice', async () => {
    await recordKeepRun(file, FP, '2026-12-29T10:00:00.000Z', 4)
    expect((await readChoices(file)).size).toBe(0)
  })

  it('moves a damaged file aside, never deletes it, and counts as no choices', async () => {
    await writeFile(file, '{ not json', 'utf8')
    expect((await readChoices(file)).size).toBe(0)
    const names = await readdir(dir)
    expect(names.some((n) => n.startsWith('save-keep-choices.json.damaged-'))).toBe(true)
    expect(names).not.toContain('save-keep-choices.json')
  })

  it('rejects a file with an unknown choice value', () => {
    expect(parseChoices(JSON.stringify({ format: 1, cards: { [FP]: { choice: 'maybe' } } }))).toBeNull()
  })

  it('rejects a file with an unknown format', () => {
    expect(parseChoices(JSON.stringify({ format: 2, cards: {} }))).toBeNull()
  })

  it('writes a file that reads back identical', async () => {
    await setKeepChoice(file, FP, 'off')
    const text = await readFile(file, 'utf8')
    expect(text).toBe(serialiseChoices(await readChoices(file)))
  })

  it('leaves no temporary file behind after a write', async () => {
    await setKeepChoice(file, FP, 'yes')
    const names = await readdir(dir)
    expect(names.filter((n) => n.endsWith('.tmp'))).toEqual([])
  })
})

describe('keep-a-copy sentences', () => {
  it('says nothing when nothing new was kept', () => {
    expect(keptSentence(0)).toBeNull()
  })

  it('says how many new saves were kept', () => {
    expect(keptSentence(4)).toBe('Kept 4 new saves.')
    expect(keptSentence(1)).toBe('Kept 1 new save.')
  })

  it('says how many could not be read', () => {
    expect(unreadableSentence(0)).toBeNull()
    expect(unreadableSentence(2)).toContain('2 saves on this card couldn')
  })

  it('says a missing save is safe in the copies, and never implies removal', () => {
    expect(missingSentence(0)).toBeNull()
    expect(missingSentence(3)).toBe('3 saves from last time are missing on this card. The copies are safe here.')
  })

  it('shows the last run when there is one', () => {
    expect(lastRunSentence(null, null)).toBeNull()
    expect(lastRunSentence('not a date', 2)).toBeNull()
    expect(lastRunSentence('2026-12-29T10:00:00.000Z', 2)).toContain('2 new saves then')
  })
})
