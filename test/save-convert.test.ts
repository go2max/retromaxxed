import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listChanges, undoChange } from '../src/core/changes'
import { applyConvert, convertOptionsOf, convertRows, pairFor, planConvert, SAVE_PAIRS } from '../src/core/save-convert'
import { readSaves } from '../src/core/save-list'
import { cardOf, cleanup, makeCard, put, type CardFixture } from './saves-helpers'

/*
 * Use a save in another emulator. Every case uses a fake card in a temp folder: never a real disk.
 * GBA sizes are the real ones from data/save-pairs.json. The test names avoid characters Windows forbids.
 */

let fx: CardFixture
const SRAM = Buffer.alloc(32768, 0x5a)
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const abs = (rel: string) => join(fx.games, ...rel.split('/'))

async function keyFor(name: string, partition = 'EASYROMS'): Promise<string> {
  const listing = await readSaves(fx.drive)
  const hit = listing.saves.find((s) => s.partition === partition && s.files.some((f) => f.rel === name))
  if (!hit) throw new Error(`no save ${name}`)
  return hit.key
}

async function pairPreview(key: string, pair = 'gba-sav-srm') {
  const preview = await planConvert(fx.drive, key, pair)
  if (!('planId' in preview)) throw new Error(`refused: ${preview.refused}`)
  return preview
}

beforeEach(async () => {
  fx = await makeCard('Convert card')
  await put(fx.games, 'gba/Zelda.gba', 'rom')
  await put(fx.games, 'gba/Zelda.srm', SRAM)
})

afterEach(async () => {
  await cleanup(fx.root)
})

describe('pairs and offers', () => {
  it('has one GBA pair with a source and the untested status', () => {
    const pair = SAVE_PAIRS.find((p) => p.id === 'gba-sav-srm')!
    expect(pair.status).toBe('Not tried on a handheld')
    expect(pair.source).toBe('https://github.com/libretro/gpsp/issues/228')
    expect(pair.sizes).toEqual([512, 8192, 32768, 65536, 131072])
  })

  it('pairs .sav and .srm both ways, and nothing else', () => {
    expect(pairFor('gba', 'Zelda.srm')?.toName).toBe('Zelda.sav')
    expect(pairFor('gba', 'Zelda.SAV')?.toName).toBe('Zelda.srm')
    expect(pairFor('gba', 'Zelda.state1')).toBeNull()
    expect(pairFor('nes', 'Zelda.srm')).toBeNull()
  })

  it('offers a save state nothing, with a one-sentence reason', async () => {
    await put(fx.games, 'gba/Zelda.state1', 'state bytes')
    const listing = await readSaves(fx.drive)
    const state = listing.saves.find((s) => s.kind === 'save-state')!
    const { offers, reason } = convertOptionsOf(state)
    expect(offers).toEqual([])
    expect(reason).toMatch(/^A save state is a snapshot that only the emulator that made it can read/)
  })
})

describe('copy both ways', () => {
  it('gives the exact bytes .srm to .sav', async () => {
    const preview = await pairPreview(await keyFor('Zelda.srm'))
    expect(preview.toName).toBe('Zelda.sav')
    expect(preview.status).toBe('Not tried on a handheld')
    const out = await applyConvert(fx.drive, preview.planId)
    expect(out).toMatchObject({ status: 'done' })
    expect(await readFile(abs('gba/Zelda.sav'))).toEqual(SRAM)
    expect(await readFile(abs('gba/Zelda.srm'))).toEqual(SRAM)
  })

  it('gives the exact bytes .sav to .srm', async () => {
    await put(fx.games, 'gba/Mario.sav', Buffer.alloc(8192, 0x11))
    const preview = await pairPreview(await keyFor('Mario.sav'))
    expect(preview.toName).toBe('Mario.srm')
    await applyConvert(fx.drive, preview.planId)
    expect(await readFile(abs('gba/Mario.srm'))).toEqual(Buffer.alloc(8192, 0x11))
  })
})

describe('sizes and content', () => {
  it('refuses a file one byte too big, and writes nothing', async () => {
    await put(fx.games, 'gba/Off.srm', Buffer.alloc(8193, 1))
    const result = await planConvert(fx.drive, await keyFor('Off.srm'), 'gba-sav-srm')
    expect(result).toEqual({ refused: expect.stringContaining('This file is 8193 bytes') })
    await expect(stat(abs('gba/Off.sav'))).rejects.toThrow()
  })

  it('refuses a file one byte too small', async () => {
    await put(fx.games, 'gba/Short.srm', Buffer.alloc(32767, 1))
    expect(await planConvert(fx.drive, await keyFor('Short.srm'), 'gba-sav-srm')).toHaveProperty('refused')
  })

  it('refuses an empty save', async () => {
    await put(fx.games, 'gba/Blank.srm', Buffer.alloc(512, 0))
    const result = await planConvert(fx.drive, await keyFor('Blank.srm'), 'gba-sav-srm')
    expect(result).toEqual({ refused: 'This save is empty, so it is not copied.' })
  })

  it('refuses a save state between emulators', async () => {
    await put(fx.games, 'gba/Zelda.state1', Buffer.alloc(32768, 3))
    const result = await planConvert(fx.drive, await keyFor('Zelda.state1'), 'gba-sav-srm')
    expect(result).toHaveProperty('refused')
  })

  it('leaves a save of a file that changed after the list was read', async () => {
    const preview = await pairPreview(await keyFor('Zelda.srm'))
    await writeFile(abs('gba/Zelda.srm'), Buffer.alloc(32768, 9))
    expect(await applyConvert(fx.drive, preview.planId)).toEqual({ refused: expect.stringContaining('changed since the preview') })
    await expect(stat(abs('gba/Zelda.sav'))).rejects.toThrow()
  })
})

describe('existing target', () => {
  it('refuses when the new name exists, in any letter case, and keeps both files', async () => {
    await put(fx.games, 'gba/ZELDA.SAV', Buffer.alloc(32768, 7))
    const result = await planConvert(fx.drive, await keyFor('Zelda.srm'), 'gba-sav-srm')
    expect(result).toEqual({ refused: expect.stringContaining('already beside this save') })
    expect(await readFile(abs('gba/ZELDA.SAV'))).toEqual(Buffer.alloc(32768, 7))
  })

  it('refuses at apply when a file appears after the preview', async () => {
    const preview = await pairPreview(await keyFor('Zelda.srm'))
    await put(fx.games, 'gba/Zelda.sav', 'someone else')
    expect(await applyConvert(fx.drive, preview.planId)).toEqual({ refused: expect.stringContaining('already there') })
    expect(await readFile(abs('gba/Zelda.sav'), 'utf8')).toBe('someone else')
  })
})

describe('undo and partitions', () => {
  it('undo removes the copy and gives back identical files', async () => {
    const before = await readdir(join(fx.games, 'gba')).then((n) => n.sort())
    const bytesBefore = sha(await readFile(abs('gba/Zelda.srm')))
    const preview = await pairPreview(await keyFor('Zelda.srm'))
    const out = await applyConvert(fx.drive, preview.planId)
    if (!('changeId' in out!)) throw new Error('not done')
    expect((await listChanges(fx.drive)).some((c) => c.id === out.changeId)).toBe(true)
    const undo = await undoChange(fx.drive, out.changeId)
    expect(undo.status).toBe('done')
    expect(await readdir(join(fx.games, 'gba')).then((n) => n.sort())).toEqual(before)
    expect(sha(await readFile(abs('gba/Zelda.srm')))).toBe(bytesBefore)
  })

  it('a plan is used once', async () => {
    const preview = await pairPreview(await keyFor('Zelda.srm'))
    await applyConvert(fx.drive, preview.planId)
    expect(await applyConvert(fx.drive, preview.planId)).toEqual({ refused: expect.stringContaining('expired') })
  })

  it('writes only in the partition the save is on', async () => {
    const second = join(fx.root, 'EEROMS')
    await mkdir(join(second, 'gba'), { recursive: true })
    await writeFile(join(second, 'gba', 'Metroid.srm'), Buffer.alloc(8192, 4))
    fx.drive = cardOf('Two partitions', [
      { label: 'EASYROMS', mountPath: fx.games },
      { label: 'EEROMS', mountPath: second }
    ])
    const preview = await pairPreview(await keyFor('Metroid.srm', 'EEROMS'))
    await applyConvert(fx.drive, preview.planId)
    expect(await readFile(join(second, 'gba', 'Metroid.sav'))).toEqual(Buffer.alloc(8192, 4))
    await expect(stat(abs('gba/Metroid.sav'))).rejects.toThrow()
  })
})

describe('looking changes nothing', () => {
  it('the list reads only and lists GBA saves with a reason or an offer', async () => {
    await put(fx.games, 'gba/Odd.srm', Buffer.alloc(100, 1))
    const before = sha(await readFile(abs('gba/Zelda.srm')))
    const rows = await convertRows(fx.drive)
    expect(rows).not.toBeNull()
    expect(rows!.find((r) => r.fileName === 'Zelda.srm')!.offers).toHaveLength(1)
    expect(rows!.find((r) => r.fileName === 'Odd.srm')!.reason).toContain('100 bytes')
    expect(sha(await readFile(abs('gba/Zelda.srm')))).toBe(before)
    expect((await readdir(join(fx.games, 'gba'))).sort()).toEqual(['Odd.srm', 'Zelda.gba', 'Zelda.srm'])
  })
})

describe('offer reason', () => {
  it('every offer says why its name was chosen, from the pairs data', async () => {
    const { convertOptionsOf } = await import('../src/core/save-convert')
    const save = { kind: 'in-game', state: 'ok', folder: 'gba', files: [{ rel: 'Zelda.srm', bytes: 32768 }], bytes: 32768 } as never
    const { offers } = convertOptionsOf(save)
    expect(offers).toHaveLength(1)
    expect(offers[0]!.reason).toContain('Zelda.sav')
    expect(offers[0]!.reason.length).toBeGreaterThan(20)
  })
})
