import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, makeCard, put, type CardFixture } from './saves-helpers'
import { keepSaves, linkAfterWrite, resolveCardFolder, vaultIndexOf } from '../src/core/save-vault'
import type { Drive } from '../src/core/types'

/*
 * After a finished write (new cards, format, move) the card's new mark is linked to the folder its copies were in, so
 * the saves stay with the card. Nothing is linked for an unchanged mark, a card without volume ids, or an open question.
 */

let fx: CardFixture

beforeEach(async () => {
  fx = await makeCard('Written card')
  await put(fx.games, 'gba/Zelda.gba', 'rom')
  await put(fx.games, 'gba/Zelda.srm', 'the save before the write')
})

afterEach(async () => {
  await cleanup(fx.root)
})

const marked = (volumeId: string): Drive => ({ ...fx.drive, partitions: fx.drive.partitions.map((p, i) => ({ ...p, volumeId: `${volumeId}-${i}` })) })

describe('a finished write', () => {
  it('links the new mark to the folder of the old mark; the copies are found after the write', async () => {
    const before = marked('AAAA-1111')
    expect(await keepSaves(before, fx.vault)).toMatchObject({ status: 'kept' })
    const folder = (await resolveCardFolder(before, fx.vault)) as { folder: string }
    const after = marked('NEW-2222')
    expect(await linkAfterWrite(fx.vault, before, after)).toBe('linked')
    expect(await resolveCardFolder(after, fx.vault)).toEqual({ kind: 'linked', folder: folder.folder })
    const index = await vaultIndexOf(after, fx.vault)
    expect(Object.values(index!.index.saves).length).toBe(1)
  })

  it('a second write of the same card links nothing new, and an unchanged mark says so', async () => {
    const before = marked('AAAA-1111')
    await keepSaves(before, fx.vault)
    expect(await linkAfterWrite(fx.vault, before, before)).toBe('same')
  })

  it('a card without volume ids links nothing: it has no mark to tell it apart by', async () => {
    const before = marked('AAAA-1111')
    await keepSaves(before, fx.vault)
    expect(await linkAfterWrite(fx.vault, before, fx.drive)).toBe('nothing')
  })

  it('links nothing while a question is open: the old copies may be another card\'s', async () => {
    await keepSaves(fx.drive, fx.vault) // an earlier version's sizes-only folder
    const before = marked('AAAA-1111')
    expect(await linkAfterWrite(fx.vault, before, marked('NEW-2222'))).toBe('nothing')
    const names = await readdir(join(fx.vault, 'saves'))
    expect(names).toHaveLength(1)
  })
})
