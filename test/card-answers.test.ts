import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cleanup, makeCard, put, type CardFixture } from './saves-helpers'
import { ANSWERS_FILE, cardFolderName, keepSaves, localDay, recordCardAnswer, resolveCardFolder } from '../src/core/save-vault'
import type { Drive } from '../src/core/types'

let fx: CardFixture

beforeEach(async () => {
  fx = await makeCard('Kept card')
  await put(fx.games, 'gba/Zelda.gba', 'rom')
  await put(fx.games, 'gba/Zelda.srm', 'first save bytes')
})

afterEach(async () => {
  await cleanup(fx.root)
})

const marked = (volumeId: string, base: Drive = fx.drive): Drive => ({
  ...base,
  partitions: base.partitions.map((p) => ({ ...p, volumeId }))
})
const saves = (vault: string) => join(vault, 'saves')
const day = (offset: number) => new Date(2026, 5, 10 + offset, 12, 0, 0)

/** An earlier app's sizes-only folder, with its copies, and the strong card A and B of the same size. */
async function oldFolderOf(): Promise<string> {
  await keepSaves(fx.drive, fx.vault)
  const [old] = (await readdir(saves(fx.vault))).sort()
  return join(saves(fx.vault), old!)
}

describe('remembered answers', () => {
  it('"other" makes the card use its own folder from then on, and the old folder is left alone', async () => {
    const old = await oldFolderOf()
    const before = await readFile(join(old, 'index.json'), 'utf8')
    const a = marked('AAAA-1111')
    expect((await resolveCardFolder(a, fx.vault, day(0))).kind).toBe('ask')
    expect(await recordCardAnswer(a, fx.vault, 'other', day(0))).toBe('saved')
    const choice = await resolveCardFolder(a, fx.vault, day(0))
    expect(choice).toEqual({ kind: 'own', folder: join(saves(fx.vault), cardFolderName(a)) })
    expect(await readFile(join(old, 'index.json'), 'utf8')).toBe(before)
    const record = JSON.parse(await readFile(join(saves(fx.vault), cardFolderName(a), ANSWERS_FILE), 'utf8'))
    expect(record).toEqual({ version: 1, answers: [{ oldFolder: old.split(/[\\/]/).pop(), answer: 'other', day: localDay(day(0)) }] })
  })

  it('a second identical card is still asked: the answer is for one pair only', async () => {
    await oldFolderOf()
    const a = marked('AAAA-1111')
    const b = marked('BBBB-2222')
    expect(await recordCardAnswer(a, fx.vault, 'other', day(0))).toBe('saved')
    expect((await resolveCardFolder(b, fx.vault, day(0))).kind).toBe('ask')
  })

  it('"not-sure" is shown folded on the same day, and asked again on a later day', async () => {
    const old = await oldFolderOf()
    const a = marked('AAAA-1111')
    expect(await recordCardAnswer(a, fx.vault, 'not-sure', day(0))).toBe('saved')
    const same = await resolveCardFolder(a, fx.vault, day(0))
    expect(same).toMatchObject({ kind: 'own', openQuestion: true, oldFolder: old })
    const later = await resolveCardFolder(a, fx.vault, day(1))
    expect(later).toMatchObject({ kind: 'ask', oldFolder: old })
  })

  it('a "yes" links the old folder to this card, and the question is gone', async () => {
    const old = await oldFolderOf()
    const a = marked('AAAA-1111')
    expect(await recordCardAnswer(a, fx.vault, 'yes', day(0))).toBe('linked')
    expect(await resolveCardFolder(a, fx.vault, day(0))).toEqual({ kind: 'linked', folder: old })
  })

  it('says "no-question" when nothing is open, and writes nothing', async () => {
    const a = marked('AAAA-1111')
    expect(await recordCardAnswer(a, fx.vault, 'other', day(0))).toBe('no-question')
    expect(await readdir(saves(fx.vault)).catch(() => [])).toEqual([])
  })

  it('a damaged answers file counts as no answers, is set aside, and is never written over', async () => {
    await oldFolderOf()
    const a = marked('AAAA-1111')
    const own = join(saves(fx.vault), cardFolderName(a))
    await mkdir(own, { recursive: true })
    await writeFile(join(own, ANSWERS_FILE), '{ "version": 1, "answers": [ {')
    expect(await resolveCardFolder(a, fx.vault, day(0))).toMatchObject({ kind: 'own', openQuestion: true })
    expect(await recordCardAnswer(a, fx.vault, 'other', day(0))).toBe('saved')
    const kept = await readdir(join(own, 'damaged'))
    expect(kept.some((n) => n.startsWith('card-answers.'))).toBe(true)
    const aside = await readFile(join(own, 'damaged', kept.find((n) => n.startsWith('card-answers.'))!), 'utf8')
    expect(aside).toBe('{ "version": 1, "answers": [ {')
    expect(await resolveCardFolder(a, fx.vault, day(0))).toMatchObject({ kind: 'own' })
    expect((await resolveCardFolder(a, fx.vault, day(0))).openQuestion).toBeUndefined()
  })

  it('an answers file of the wrong shape is damaged too', async () => {
    await oldFolderOf()
    const a = marked('AAAA-1111')
    const own = join(saves(fx.vault), cardFolderName(a))
    await mkdir(own, { recursive: true })
    await writeFile(join(own, ANSWERS_FILE), JSON.stringify({ version: 1, answers: [{ oldFolder: '../etc', answer: 'other', day: '2026-06-10' }] }))
    expect(await resolveCardFolder(a, fx.vault, day(0))).toMatchObject({ kind: 'own', openQuestion: true })
    expect(await recordCardAnswer(a, fx.vault, 'other', day(0))).toBe('saved')
  })

  it('an older app still finds the folder by its sizes after answers are kept', async () => {
    await oldFolderOf()
    const a = marked('AAAA-1111')
    await recordCardAnswer(a, fx.vault, 'other', day(0))
    const sizes = (await import('../src/core/save-vault')).fingerprintOf(fx.drive)!
    const found = (await readdir(saves(fx.vault))).filter((n) => n === sizes || n.endsWith(` ${sizes}`))
    expect(found).toHaveLength(2)
  })
})
