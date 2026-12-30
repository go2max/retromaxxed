import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listChanges, undoChange } from '../src/core/changes'
import { applyRepair, planRepair, repairRows, stripCopyMark } from '../src/core/save-repair'
import { cleanup, makeCard, put, type CardFixture } from './saves-helpers'

/*
 * Saves that could be put right. Every case uses a fake card in a temp folder. Names avoid characters Windows forbids.
 */

let fx: CardFixture
const SRAM = Buffer.alloc(32768, 0x5a)

async function names(): Promise<string[]> {
  return (await readdir(join(fx.games, 'gba'))).sort()
}

beforeEach(async () => {
  fx = await makeCard('Repair card')
  await put(fx.games, 'gba/Zelda.gba', 'rom')
})

afterEach(async () => {
  await cleanup(fx.root)
})

describe('stripCopyMark', () => {
  it('takes one trailing copy mark off, and nothing else', () => {
    expect(stripCopyMark('Zelda (1)')).toBe('Zelda')
    expect(stripCopyMark('Zelda - Copy')).toBe('Zelda')
    expect(stripCopyMark('Zelda copy 2')).toBe('Zelda')
    expect(stripCopyMark('Zelda (copy)')).toBe('Zelda')
    expect(stripCopyMark('Zelda (USA)')).toBeNull()
    expect(stripCopyMark('Copycat')).toBeNull()
    expect(stripCopyMark('Zelda')).toBeNull()
  })
})

describe('repairRows on a fake card', () => {
  it('offers the game name for a save with a copy mark and a game beside it', async () => {
    await put(fx.games, 'gba/Zelda (1).srm', SRAM)
    const rows = await repairRows(fx.drive)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ fromName: 'Zelda (1).srm', toName: 'Zelda.srm' })
  })

  it('shows both and offers nothing when a save with the right name is already beside it', async () => {
    await put(fx.games, 'gba/Zelda.srm', SRAM)
    await put(fx.games, 'gba/Zelda (2).srm', Buffer.alloc(32768, 0x33))
    const rows = await repairRows(fx.drive)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.toName).toBeNull()
    expect(rows[0]!.reason).toContain('Both are shown')
  })

  it('gives no offer for a copy-marked save with no game of that name', async () => {
    await put(fx.games, 'gba/Lost (1).srm', SRAM)
    const rows = await repairRows(fx.drive)
    expect(rows[0]!.toName).toBeNull()
    expect(rows[0]!.reason).toContain('no game called Lost')
  })

  it('gives no offer for a save state, which is not a name problem this app can judge', async () => {
    await put(fx.games, 'gba/Zelda (1).state1', 'state')
    expect(await repairRows(fx.drive)).toEqual([])
  })
})

describe('planRepair and applyRepair', () => {
  it('renames the save from a preview, and one Undo puts the old name back with the same bytes', async () => {
    await put(fx.games, 'gba/Zelda (1).srm', SRAM)
    const preview = await planRepair(fx.drive, (await repairRows(fx.drive))[0]!.key)
    if (!('planId' in preview)) throw new Error(preview.refused)
    expect(preview).toMatchObject({ fromName: 'Zelda (1).srm', toName: 'Zelda.srm' })

    const out = await applyRepair(fx.drive, preview.planId)
    expect(out).toMatchObject({ status: 'done' })
    expect(await names()).toContain('Zelda.srm')
    expect(await names()).not.toContain('Zelda (1).srm')

    const changeId = (out as { changeId: string }).changeId
    expect((await listChanges(fx.drive)).some((c) => c.id === changeId)).toBe(true)
    expect(await undoChange(fx.drive, changeId)).toMatchObject({ status: 'done' })
    expect(await readFile(join(fx.games, 'gba', 'Zelda (1).srm'))).toEqual(SRAM)
  })

  it('never writes over a save that is already at the new name', async () => {
    await put(fx.games, 'gba/Zelda (1).srm', SRAM)
    await put(fx.games, 'gba/Zelda.srm', Buffer.alloc(32768, 0x33))
    const preview = await planRepair(fx.drive, (await repairRows(fx.drive))[0]!.key)
    expect('refused' in preview).toBe(true)
    expect(await readFile(join(fx.games, 'gba', 'Zelda.srm'))).toEqual(Buffer.alloc(32768, 0x33))
  })

  it('refuses a preview that is used a second time', async () => {
    await put(fx.games, 'gba/Zelda (1).srm', SRAM)
    const preview = await planRepair(fx.drive, (await repairRows(fx.drive))[0]!.key)
    if (!('planId' in preview)) throw new Error(preview.refused)
    expect(await applyRepair(fx.drive, preview.planId)).toMatchObject({ status: 'done' })
    expect(await applyRepair(fx.drive, preview.planId)).toMatchObject({ refused: expect.any(String) })
  })

  it('refuses a key that is not on the list', async () => {
    expect(await planRepair(fx.drive, 'gba|nope|x')).toMatchObject({ refused: expect.any(String) })
  })
})
