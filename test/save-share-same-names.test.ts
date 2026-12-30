import { afterEach, describe, expect, it } from 'vitest'
import { keyOf } from '../src/core/save-list'
import { keepSaves, vaultIndexOf } from '../src/core/save-vault'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { addSharedToCard, forgetPlanned, openSharedFile, planShare, readPlanned } from '../src/core/save-share'
import { readZip } from '../src/core/share-zip'
import { cleanup, makeCard, paramSfo, put, type CardFixture } from './saves-helpers'

const made: CardFixture[] = []
afterEach(async () => {
  while (made.length) await cleanup(made.pop()!.root)
})

// A PSP save with two files of the same name in different folders inside the one save folder.
async function pspCard(name: string): Promise<CardFixture> {
  const fx = await makeCard(name)
  made.push(fx)
  const save = 'psp/PSP/SAVEDATA/ULUS-10001'
  await put(fx.games, `${save}/PARAM.SFO`, paramSfo('Same Names'))
  await put(fx.games, `${save}/DATA/slot.bin`, 'data slot bytes')
  await put(fx.games, `${save}/BACKUP/slot.bin`, 'backup slot bytes')
  expect((await keepSaves(fx.drive, fx.vault)).status).toBe('kept')
  return fx
}

describe('sharing a PSP save whose files share a name', () => {
  it('keeps both files, in their own folders, through share and add to another card', async () => {
    const a = await pspCard('Share A')
    const key = keyOf(a.drive.partitions[0]!.label!, 'psp', 'PSP/SAVEDATA/ULUS-10001')
    const plan = await planShare(a.drive, a.vault, key)
    if (!plan.ok) throw new Error(plan.reason)
    const planned = readPlanned(plan.preview.planId)
    if (!planned) throw new Error('no prepared file')
    forgetPlanned(plan.preview.planId)
    const zipPath = join(a.root, 'shared.zip')
    await writeFile(zipPath, planned.bytes)
    const read = readZip(planned.bytes, { maxFileBytes: 1 << 20, maxTotalBytes: 1 << 20, maxEntries: 10, maxZipBytes: 1 << 20 })
    if (!read.ok) throw new Error(read.reason)
    const zipNames = read.entries.map((e) => e.name).sort()
    expect(zipNames.filter((n: string) => n.endsWith('slot.bin'))).toHaveLength(2)

    const b = await pspCard('Share B-empty')
    await put(b.games, 'psp/Same Names.iso', 'the game on the receiving card')
    const opened = await openSharedFile(b.drive, zipPath)
    if (!opened.ok) throw new Error(opened.reason)
    const added = await addSharedToCard(b.drive, b.vault, opened.view.openId, false)
    if (!added.ok) throw new Error(added.reason)
    const found = await vaultIndexOf(b.drive, b.vault)
    const version = found!.index.saves[added.key]!.versions.find((v) => v.id === added.versionId)
    const rels = (version?.files ?? []).map((f) => f.rel).sort()
    const save = 'PSP/SAVEDATA/ULUS-10001'
    expect(rels).toEqual([`${save}/BACKUP/slot.bin`, `${save}/DATA/slot.bin`, `${save}/PARAM.SFO`])
  })
})
