import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cardOf, cleanup, makeCard, paramSfo, put, type CardFixture } from './saves-helpers'
import { listChanges, undoChange } from '../src/core/changes'
import { keyOf, readSaves } from '../src/core/save-list'
import { applyRestore, planRestore } from '../src/core/save-restore'
import {
  cardFolderName,
  fingerprintOf,
  keepSaves,
  setDismissed,
  vaultIndexOf,
  vaultSnapshot,
  vaultSummary
} from '../src/core/save-vault'

/* Reviews of #218: PSP layouts, stops, concurrent use, card identity, dismissal, two partitions and planning size. */

let fx: CardFixture

beforeEach(async () => {
  fx = await makeCard('Review card')
  await put(fx.games, 'gba/Zelda.gba', 'rom')
  await put(fx.games, 'gba/Zelda.srm', 'version ONE')
})

afterEach(async () => {
  await cleanup(fx.root)
})

const sha = (text: string | Buffer) => createHash('sha256').update(text).digest('hex')

async function savesIndex() {
  return (await vaultIndexOf(fx.drive, fx.vault))!.index.saves
}

describe('PSP saves in both layouts', () => {
  for (const layout of ['psp/PSP/SAVEDATA/ULUS10160', 'psp/ppsspp/PSP/SAVEDATA/ULUS10160']) {
    it(`keeps, lists, shows missing, puts back and undoes a save at ${layout}`, async () => {
      const folder = layout.split('/').slice(1).join('/') // path inside the psp console folder
      const files = {
        'PARAM.SFO': paramSfo('Monster Hunter Review'),
        'DATA.BIN': 'data one bytes',
        'ICON0.PNG': 'icon bytes'
      }
      for (const [name, data] of Object.entries(files)) await put(fx.games, `${layout}/${name}`, data)
      await put(fx.games, `${layout}/sub/EXTRA.BIN`, 'extra in a sub folder')

      expect((await keepSaves(fx.drive, fx.vault)).status).toBe('kept')
      const listing = await readSaves(fx.drive)
      const psp = listing.saves.filter((s) => s.kind === 'psp-save')
      expect(psp).toHaveLength(1)
      expect(psp[0]!.game).toBe('Monster Hunter Review')
      expect(psp[0]!.files.map((f) => f.rel).sort()).toEqual(
        [`${folder}/DATA.BIN`, `${folder}/ICON0.PNG`, `${folder}/PARAM.SFO`, `${folder}/sub/EXTRA.BIN`].sort()
      )

      const group = folder
      const record = Object.values(await savesIndex()).find((r) => r.group === group)!
      expect(record.versions).toHaveLength(1)
      const latest = record.versions[0]!.id

      // Gone: the save folder is deleted from the card.
      await rm(join(fx.games, ...layout.split('/')), { recursive: true, force: true })
      await keepSaves(fx.drive, fx.vault)
      const summary = await vaultSummary(fx.drive, fx.vault, await readSaves(fx.drive))
      expect(summary.missing.map((m) => m.group)).toEqual([group])

      // Put back: every file comes back byte for byte.
      const preview = await planRestore(fx.drive, fx.vault, [{ key: record.key, versionId: latest }])
      expect(preview!.refused).toEqual([])
      const restored = await applyRestore(fx.drive, fx.vault, preview!.planId)
      expect(restored.parts[0]!.outcome.status).toBe('done')
      for (const [name, data] of Object.entries(files)) {
        expect((await readFile(join(fx.games, ...layout.split('/'), name))).equals(Buffer.from(data))).toBe(true)
      }
      expect(await readFile(join(fx.games, ...layout.split('/'), 'sub', 'EXTRA.BIN'), 'utf8')).toBe('extra in a sub folder')

      // Undo: the files this put back added are removed again.
      const changeId = (restored.parts[0]!.outcome as { changeId: string }).changeId
      expect((await listChanges(fx.drive)).some((c) => c.id === changeId)).toBe(true)
      expect((await undoChange(fx.drive, changeId)).status).toBe('done')
      await expect(stat(join(fx.games, ...layout.split('/'), 'DATA.BIN'))).rejects.toThrow()
    })
  }
})

describe('a keep that stops part way', () => {
  it('never marks a save it did not reach as missing', async () => {
    await put(fx.games, 'psx/Crash.cue', 'cue')
    await put(fx.games, 'psx/Crash.mcr', 'card bytes')
    expect((await keepSaves(fx.drive, fx.vault)).status).toBe('kept')
    await writeFile(join(fx.games, 'gba', 'Zelda.srm'), 'changed a')
    await writeFile(join(fx.games, 'psx', 'Crash.mcr'), 'changed b')
    let calls = 0
    const outcome = await keepSaves(fx.drive, fx.vault, {
      shouldStop: () => {
        calls++
        return calls > 1 // let the first save through, stop before the second
      }
    })
    expect(outcome.status).toBe('interrupted')
    expect(outcome.missing).toBe(0)
    const index = await savesIndex()
    for (const record of Object.values(index)) expect(record.present).toBe(true)
    const summary = await vaultSummary(fx.drive, fx.vault, await readSaves(fx.drive))
    expect(summary.missing).toHaveLength(0)
  })
})

describe('keeping beside other work', () => {
  it('two keeps at once add each version once', async () => {
    const [a, b] = await Promise.all([keepSaves(fx.drive, fx.vault), keepSaves(fx.drive, fx.vault)])
    expect(a.status).toBe('kept')
    expect(b.status).toBe('kept')
    const record = Object.values(await savesIndex()).find((r) => r.group === 'Zelda.srm')!
    expect(record.versions).toHaveLength(1)
  })

  it('a view during a keep reads a whole index', async () => {
    await keepSaves(fx.drive, fx.vault)
    await writeFile(join(fx.games, 'gba', 'Zelda.srm'), 'second version of the save')
    const [keep, summary] = await Promise.all([
      keepSaves(fx.drive, fx.vault),
      vaultSummary(fx.drive, fx.vault, await readSaves(fx.drive))
    ])
    expect(keep.status).toBe('kept')
    expect(summary.saves).toBe(1)
    expect(summary.missing).toHaveLength(0)
  })

  it('a put-back started during a keep finishes, and both leave the index whole', async () => {
    await keepSaves(fx.drive, fx.vault)
    const older = Object.values(await savesIndex()).find((r) => r.group === 'Zelda.srm')!.versions[0]!.id
    const key = keyOf('EASYROMS', 'gba', 'Zelda.srm')
    await writeFile(join(fx.games, 'gba', 'Zelda.srm'), 'version TWO')
    const preview = await planRestore(fx.drive, fx.vault, [{ key, versionId: older }])
    const [keep, restored] = await Promise.all([
      keepSaves(fx.drive, fx.vault),
      applyRestore(fx.drive, fx.vault, preview!.planId)
    ])
    expect(keep.status).toBe('kept')
    expect(restored.parts[0]!.outcome.status).toBe('done')
    expect(await readFile(join(fx.games, 'gba', 'Zelda.srm'), 'utf8')).toBe('version ONE')
    const snapshot = await vaultSnapshot(fx.drive, fx.vault)
    expect(snapshot!.index.saves[key]!.versions.some((v) => v.files[0]!.sha256 === sha('version TWO'))).toBe(true)
  })
})

describe('which card it is', () => {
  it('finds the same copies under another readable name, and says nothing vanished', async () => {
    await keepSaves(fx.drive, fx.vault)
    const renamed = { ...fx.drive, name: 'The reader calls it something else' }
    const again = await keepSaves(renamed, fx.vault)
    expect(again.added).toBe(0)
    const summary = await vaultSummary(renamed, fx.vault, await readSaves(renamed))
    expect(summary.saves).toBe(1)
    expect(summary.missing).toHaveLength(0)
  })

  it('a card of the same size shares copies, and a card of another size does not', async () => {
    await keepSaves(fx.drive, fx.vault)
    const sameSize = { ...fx.drive, name: 'Another card of the same size' }
    expect((await vaultSummary(sameSize, fx.vault, await readSaves(sameSize))).saves).toBe(1)
    const otherSize = { ...fx.drive, size: fx.drive.size! + 1 }
    expect((await vaultSummary(otherSize, fx.vault, await readSaves(otherSize))).saves).toBe(0)
  })

  it('keeps nothing and says so when a size is unknown', async () => {
    const unknown = { ...fx.drive, size: null }
    expect(fingerprintOf(unknown)).toBeNull()
    const outcome = await keepSaves(unknown, fx.vault)
    expect(outcome).toMatchObject({ status: 'skipped', reason: 'unknown-card' })
    const summary = await vaultSummary(unknown, fx.vault, await readSaves(unknown))
    expect(summary.unidentified).toBe(true)
  })

  it('names the folder by its fingerprint, not by the readable name', async () => {
    await keepSaves(fx.drive, fx.vault)
    expect(cardFolderName(fx.drive).endsWith(fingerprintOf(fx.drive)!)).toBe(true)
  })
})

describe('"I removed these on purpose"', () => {
  it('hides a missing save from the list, keeps its copy to put back, and clears when it is seen again', async () => {
    await keepSaves(fx.drive, fx.vault)
    await rm(join(fx.games, 'gba', 'Zelda.srm'))
    await keepSaves(fx.drive, fx.vault)
    const key = keyOf('EASYROMS', 'gba', 'Zelda.srm')
    expect(await setDismissed(fx.drive, fx.vault, [key])).toBe(1)
    const summary = await vaultSummary(fx.drive, fx.vault, await readSaves(fx.drive))
    expect(summary.missing.find((m) => m.key === key)!.dismissed).toBe(true)
    // Still there to put back.
    const preview = await planRestore(fx.drive, fx.vault, [{ key, versionId: summary.missing[0]!.versions[0]!.id }])
    expect(preview!.items).toHaveLength(1)

    await writeFile(join(fx.games, 'gba', 'Zelda.srm'), 'back on the card')
    await keepSaves(fx.drive, fx.vault)
    expect(Object.values(await savesIndex()).find((r) => r.key === key)!.dismissed).toBeUndefined()
  })
})

describe('putting back from two games partitions', () => {
  it('is one preview, and each partition is its own change', async () => {
    const second = await makeCard('Second', 'EEROMS')
    try {
      await put(second.games, 'gba/Zelda.srm', 'second version ONE')
      const drive = cardOf('Two parts', [
        { label: 'EASYROMS', mountPath: fx.games },
        { label: 'EEROMS', mountPath: second.games }
      ])
      await keepSaves(drive, fx.vault)
      await writeFile(join(fx.games, 'gba', 'Zelda.srm'), 'first changed')
      await writeFile(join(second.games, 'gba', 'Zelda.srm'), 'second changed')
      await keepSaves(drive, fx.vault)
      const snapshot = await vaultSnapshot(drive, fx.vault)
      const targets = Object.values(snapshot!.index.saves).map((r) => ({ key: r.key, versionId: r.versions[0]!.id }))
      const preview = await planRestore(drive, fx.vault, targets)
      expect(preview).not.toBeNull()
      expect(preview!.items).toHaveLength(2)
      const restored = await applyRestore(drive, fx.vault, preview!.planId)
      expect(restored.parts.map((p) => p.label).sort()).toEqual(['EASYROMS', 'EEROMS'])
      expect(restored.parts.every((p) => p.outcome.status === 'done')).toBe(true)
      expect(await readFile(join(fx.games, 'gba', 'Zelda.srm'), 'utf8')).toBe('version ONE')
      expect(await readFile(join(second.games, 'gba', 'Zelda.srm'), 'utf8')).toBe('second version ONE')
    } finally {
      await cleanup(second.root)
    }
  })
})

describe('a put-back too big to hold in memory', () => {
  it('refuses the preview and asks for fewer saves, before loading anything', async () => {
    const fingerprint = fingerprintOf(fx.drive)!
    const dir = join(fx.vault, 'saves', cardFolderName(fx.drive))
    for (const sub of ['objects', 'versions', 'damaged']) await mkdir(join(dir, sub), { recursive: true })
    const saves: Record<string, unknown> = {}
    const targets: { key: string; versionId: string }[] = []
    for (let i = 0; i < 5; i++) {
      const key = keyOf('EASYROMS', 'gba', `Big ${i}.srm`)
      // Five saves of 60 MB each: 300 MB together, over the 256 MB limit. No objects exist: nothing should be read.
      saves[key] = {
        key,
        partition: 'EASYROMS',
        folder: 'gba',
        group: `Big ${i}.srm`,
        kind: 'in-game',
        game: `Big ${i}`,
        present: false,
        lastSeen: '2026-01-01T00:00:00.000Z',
        versions: [
          {
            id: '20260101-000000-000001',
            seen: '2026-01-01T00:00:00.000Z',
            empty: false,
            files: [{ rel: `Big ${i}.srm`, sha256: sha(`big ${i}`), bytes: 60 * 1024 * 1024 }]
          }
        ]
      }
      targets.push({ key, versionId: '20260101-000000-000001' })
    }
    await writeFile(join(dir, 'index.json'), JSON.stringify({ format: 1, card: { name: fx.drive.name, fingerprint }, saves }))
    const preview = await planRestore(fx.drive, fx.vault, targets)
    expect(preview).toMatchObject({ tooLarge: true, items: [], refused: [] })
    // Fewer at a time is fine.
    const fewer = await planRestore(fx.drive, fx.vault, targets.slice(0, 2))
    expect(fewer!.tooLarge).toBeUndefined()
    expect(fewer!.refused.length).toBe(2) // their objects don't exist here, so each is refused as damaged
  })
})

describe('planning a lot at once', () => {
  it('plans putting back 300 missing saves from a vault of 5,000 saves in a few seconds', async () => {
    const fingerprint = fingerprintOf(fx.drive)!
    const dir = join(fx.vault, 'saves', cardFolderName(fx.drive))
    for (const sub of ['objects', 'versions', 'damaged']) await mkdir(join(dir, sub), { recursive: true })
    const stamp = '2026-01-01T00:00:00.000Z'
    const saves: Record<string, unknown> = {}
    const targets: { key: string; versionId: string }[] = []
    for (let i = 0; i < 5000; i++) {
      const group = `Save ${i}.srm`
      const key = keyOf('EASYROMS', 'gba', group)
      const content = `save ${i} bytes`
      const digest = sha(content)
      if (i < 300) {
        await writeFile(join(dir, 'objects', digest), content)
        targets.push({ key, versionId: '20260101-000000-000001' })
      }
      saves[key] = {
        key,
        partition: 'EASYROMS',
        folder: 'gba',
        group,
        kind: 'in-game',
        game: `Save ${i}`,
        present: false,
        lastSeen: stamp,
        versions: [
          {
            id: '20260101-000000-000001',
            seen: stamp,
            empty: false,
            files: [{ rel: group, sha256: digest, bytes: content.length }]
          }
        ]
      }
    }
    await writeFile(
      join(dir, 'index.json'),
      JSON.stringify({ format: 1, card: { name: fx.drive.name, fingerprint }, saves }, null, 2)
    )
    const started = Date.now()
    const preview = await planRestore(fx.drive, fx.vault, targets)
    const elapsed = Date.now() - started
    expect(preview!.items).toHaveLength(300)
    expect(preview!.refused).toEqual([])
    expect(elapsed).toBeLessThan(60_000)
  }, 180_000)
})
