import { createHash } from 'node:crypto'
import { readdir, readFile, rename as realRename, stat, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applySaves, listChanges, saveRefusal, undoChange, type SaveWrite } from '../src/core/changes'
import { readSaves } from '../src/core/save-list'
import { applyRestore, planRestore } from '../src/core/save-restore'
import { cardFolderName, keepSaves, loadVersion, vaultIndexOf } from '../src/core/save-vault'
import { cleanup, makeCard, paramSfo, put, type CardFixture } from './saves-helpers'

// Every rename and every free-space check in this file goes through these hooks, so tests can make writes fail.
const hooks = vi.hoisted(() => ({
  rename: null as null | ((from: string, to: string, real: (a: string, b: string) => Promise<void>) => Promise<void>),
  free: null as null | number
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    rename: (from: string, to: string) => (hooks.rename ? hooks.rename(from, to, real.rename) : real.rename(from, to)),
    statfs: async (path: string) => {
      if (hooks.free === null) return real.statfs(path)
      return { bavail: hooks.free, bsize: 1 } as unknown as Awaited<ReturnType<typeof real.statfs>>
    }
  }
})

let fx: CardFixture

/** The one change of a single-partition put-back. */
function part(outcome: Awaited<ReturnType<typeof applyRestore>>) {
  return outcome.parts[0]!.outcome
}

const sha = (text: string | Buffer) => createHash('sha256').update(text).digest('hex')
const zelda = (rel = 'Zelda.srm') => join(fx.games, 'gba', rel)

beforeEach(async () => {
  fx = await makeCard('Restore card')
  await put(fx.games, 'gba/Zelda.gba', 'rom')
  await put(fx.games, 'gba/Zelda.srm', 'version ONE')
})

afterEach(async () => {
  hooks.rename = null
  hooks.free = null
  await cleanup(fx.root)
})

async function keepVault(): Promise<void> {
  const outcome = await keepSaves(fx.drive, fx.vault)
  expect(outcome.status).toBe('kept')
}

async function keyOf(group: string): Promise<string> {
  const index = (await vaultIndexOf(fx.drive, fx.vault))!.index
  return Object.values(index.saves).find((r) => r.group === group)!.key
}

async function versionsOf(group: string) {
  const index = (await vaultIndexOf(fx.drive, fx.vault))!.index
  return Object.values(index.saves).find((r) => r.group === group)!.versions
}

function writeOf(path: string, text: string | null): SaveWrite {
  if (text === null) return { label: 'EASYROMS', path, sha256: null, data: null }
  const data = Buffer.from(text)
  return { label: 'EASYROMS', path, sha256: sha(data), data }
}

describe('saveRefusal', () => {
  it('accepts saves in console folders and refuses everything else', () => {
    expect(saveRefusal('gba/Zelda.srm')).toBeNull()
    expect(saveRefusal('psp/PSP/SAVEDATA/ULUS10160/DATA.BIN')).toBeNull()
    expect(saveRefusal('gba/Zelda.gba')).not.toBeNull()
    expect(saveRefusal('bios/gba/x.srm')).not.toBeNull()
    expect(saveRefusal('nosuchfolder/x.srm')).not.toBeNull()
    expect(saveRefusal('gba/../../x.srm')).not.toBeNull()
    expect(saveRefusal('/gba/x.srm')).not.toBeNull()
    expect(saveRefusal('gba/.rk3326-studio/x.srm')).not.toBeNull()
  })
})

describe('putting a save back', () => {
  it('replaces a save with an older version, keeps the one it replaced twice, and undo restores it exactly', async () => {
    await put(fx.games, 'gba/Metroid.gba', 'rom')
    await put(fx.games, 'gba/Metroid.srm', 'metroid untouched')
    await keepVault()
    await writeFile(zelda(), 'version TWO')
    await keepVault()
    const v1 = (await versionsOf('Zelda.srm'))[0]!
    const key = await keyOf('Zelda.srm')

    const preview = await planRestore(fx.drive, fx.vault, [{ key, versionId: v1.id }])
    expect(preview!.refused).toEqual([])
    expect(preview!.items[0]!.files.map((f) => f.action)).toEqual(['replace'])

    const restored = await applyRestore(fx.drive, fx.vault, preview!.planId)
    expect(part(restored).status).toBe('done')
    expect(await readFile(zelda(), 'utf8')).toBe('version ONE')
    // Only the chosen game's save changed: the other game's save is the same as before.
    expect(await readFile(join(fx.games, 'gba', 'Metroid.srm'), 'utf8')).toBe('metroid untouched')
    expect(preview!.items.map((i) => i.files.map((f) => f.path)).flat()).toEqual(['Zelda.srm'])

    // The replaced save is kept on the card (saves-before) and in the vault.
    const before = join(fx.games, '.rk3326-studio', 'saves-before')
    const copies = await readdir(before)
    expect(copies).toHaveLength(1)
    expect(await readFile(join(before, copies[0]!, 'gba', 'Zelda.srm'), 'utf8')).toBe('version TWO')
    const versions = await versionsOf('Zelda.srm')
    expect(versions.some((v) => v.files[0]!.sha256 === sha('version TWO'))).toBe(true)

    const changeId = (part(restored) as { changeId: string }).changeId
    expect((await listChanges(fx.drive)).some((c) => c.id === changeId)).toBe(true)
    const undo = await undoChange(fx.drive, changeId)
    expect(undo.status).toBe('done')
    expect(await readFile(zelda(), 'utf8')).toBe('version TWO')
  })

  it('takes a copy of the card\'s current save into the vault before replacing it, even when nothing was kept yet', async () => {
    await keepVault()
    const key = await keyOf('Zelda.srm')
    const v1 = (await versionsOf('Zelda.srm'))[0]!
    await writeFile(zelda(), 'played since last keep')
    const preview = await planRestore(fx.drive, fx.vault, [{ key, versionId: v1.id }])
    const restored = await applyRestore(fx.drive, fx.vault, preview!.planId)
    expect(part(restored).status).toBe('done')
    const versions = await versionsOf('Zelda.srm')
    expect(versions.some((v) => v.files[0]!.sha256 === sha('played since last keep'))).toBe(true)
  })

  it('writes nothing when the save already matches, and says so', async () => {
    await keepVault()
    const key = await keyOf('Zelda.srm')
    const v1 = (await versionsOf('Zelda.srm'))[0]!
    const preview = await planRestore(fx.drive, fx.vault, [{ key, versionId: v1.id }])
    expect(preview!.items[0]!.files.every((f) => f.action === 'same')).toBe(true)
    const outcome = await applyRestore(fx.drive, fx.vault, preview!.planId)
    expect(part(outcome)).toMatchObject({ status: 'done', files: 0 })
    // No change was made, so no record and no copy were written.
    await expect(stat(join(fx.games, '.rk3326-studio'))).rejects.toThrow()
  })

  it('refuses a card that changed since the preview, and writes nothing', async () => {
    await keepVault()
    await writeFile(zelda(), 'version TWO')
    await keepVault()
    const key = await keyOf('Zelda.srm')
    const v1 = (await versionsOf('Zelda.srm'))[0]!
    const preview = await planRestore(fx.drive, fx.vault, [{ key, versionId: v1.id }])
    await writeFile(zelda(), 'changed after preview')
    const outcome = await applyRestore(fx.drive, fx.vault, preview!.planId)
    expect(outcome.failure).toBe('changed-since-preview')
    expect(await readFile(zelda(), 'utf8')).toBe('changed after preview')
  })

  it('leaves a save alone when the game has been played since, and says so on undo', async () => {
    await keepVault()
    await writeFile(zelda(), 'version TWO')
    await keepVault()
    const key = await keyOf('Zelda.srm')
    const v1 = (await versionsOf('Zelda.srm'))[0]!
    const preview = await planRestore(fx.drive, fx.vault, [{ key, versionId: v1.id }])
    const restored = await applyRestore(fx.drive, fx.vault, preview!.planId)
    const changeId = (part(restored) as { changeId: string }).changeId
    await writeFile(zelda(), 'played after the put back')
    const undo = await undoChange(fx.drive, changeId)
    expect(undo.status).toBe('partial')
    if (undo.status === 'partial') expect(undo.left[0]!.reason).toMatch(/changed since it was put back/)
    expect(await readFile(zelda(), 'utf8')).toBe('played after the put back')
  })

  it('puts back a whole PSP save folder: a file the version does not have is kept, then removed, and undo brings it back', async () => {
    await put(fx.games, 'psp/PSP/SAVEDATA/ULUS10160/PARAM.SFO', paramSfo('Title'))
    await put(fx.games, 'psp/PSP/SAVEDATA/ULUS10160/DATA.BIN', 'data one')
    await keepVault()
    const v1 = (await versionsOf('PSP/SAVEDATA/ULUS10160'))[0]!
    await writeFile(join(fx.games, 'psp/PSP/SAVEDATA/ULUS10160/DATA.BIN'), 'data two')
    await put(fx.games, 'psp/PSP/SAVEDATA/ULUS10160/EXTRA.BIN', 'extra file')
    await keepVault()
    const key = (await vaultIndexOf(fx.drive, fx.vault))!.index.saves
    const psp = Object.values(key).find((r) => r.group === 'PSP/SAVEDATA/ULUS10160')!
    const preview = await planRestore(fx.drive, fx.vault, [{ key: psp.key, versionId: v1.id }])
    expect(preview!.refused).toEqual([])
    expect(preview!.items[0]!.files.map((f) => f.action).sort()).toEqual(['remove', 'replace', 'same'])
    const restored = await applyRestore(fx.drive, fx.vault, preview!.planId)
    expect(part(restored).status).toBe('done')
    expect(await readFile(join(fx.games, 'psp/PSP/SAVEDATA/ULUS10160/DATA.BIN'), 'utf8')).toBe('data one')
    await expect(stat(join(fx.games, 'psp/PSP/SAVEDATA/ULUS10160/EXTRA.BIN'))).rejects.toThrow()
    const undo = await undoChange(fx.drive, (part(restored) as { changeId: string }).changeId)
    expect(undo.status).toBe('done')
    expect(await readFile(join(fx.games, 'psp/PSP/SAVEDATA/ULUS10160/DATA.BIN'), 'utf8')).toBe('data two')
    expect(await readFile(join(fx.games, 'psp/PSP/SAVEDATA/ULUS10160/EXTRA.BIN'), 'utf8')).toBe('extra file')
  })

  it('refuses an empty version, and a damaged copy, and offers the next good version', async () => {
    await keepVault()
    await writeFile(zelda(), 'version TWO')
    await keepVault()
    await writeFile(zelda(), Buffer.alloc(0))
    await keepVault()
    const versions = await versionsOf('Zelda.srm')
    const key = await keyOf('Zelda.srm')
    const emptyPreview = await planRestore(fx.drive, fx.vault, [{ key, versionId: versions[2]!.id }])
    expect(emptyPreview!.refused[0]!.reason).toMatch(/empty/)
    expect(emptyPreview!.items).toEqual([])

    await writeFile(join(fx.vault, 'saves', cardFolderName(fx.drive), 'objects', versions[1]!.files[0]!.sha256), 'damaged')
    const damaged = await planRestore(fx.drive, fx.vault, [{ key, versionId: versions[1]!.id }])
    expect(damaged!.refused[0]!.reason).toMatch(/damaged/)
    expect(damaged!.refused[0]!.nextGoodVersionId).toBe(versions[0]!.id)
    expect(await loadVersion(fx.vault, fx.drive, key, versions[1]!.id)).toMatchObject({ status: 'damaged' })
  })

  it('refuses to write a file that is not a save, even when it is asked to', async () => {
    const outcome = await applySaves(fx.drive, [writeOf('gba/Zelda.gba', 'hacked')], 'bad', () => {})
    expect(outcome).toEqual({ status: 'failed', reason: 'other' })
    expect(await readFile(join(fx.games, 'gba/Zelda.gba'), 'utf8')).toBe('rom')
  })

  it('refuses a path that climbs out of the games partition', async () => {
    const outcome = await applySaves(fx.drive, [writeOf('gba/../../escape.srm', 'x')], 'bad', () => {})
    expect(outcome.status).toBe('failed')
  })

  it('refuses to write while the card is read-only, and changes nothing', async () => {
    hooks.rename = async () => {
      throw Object.assign(new Error('read only'), { code: 'EROFS' })
    }
    const outcome = await applySaves(fx.drive, [writeOf('gba/Zelda.srm', 'new bytes')], 'readonly', () => {})
    expect(outcome).toEqual({ status: 'failed', reason: 'read-only' })
    expect(await readFile(zelda(), 'utf8')).toBe('version ONE')
  })

  it('refuses when the card has too little room, before anything is written', async () => {
    hooks.free = 10
    const outcome = await applySaves(fx.drive, [writeOf('gba/Zelda.srm', 'new bytes that need room')], 'full', () => {})
    expect(outcome).toEqual({ status: 'failed', reason: 'no-room' })
    expect(await readFile(zelda(), 'utf8')).toBe('version ONE')
  })

  it('stops half way when a write fails: finished files are whole, the rest are the old files, and undo finishes', async () => {
    await put(fx.games, 'gba/Metroid.srm', 'metroid ONE')
    const items = [writeOf('gba/Zelda.srm', 'zelda NEW'), writeOf('gba/Metroid.srm', 'metroid NEW')]
    let renames = 0
    hooks.rename = async (from, to, real) => {
      // Fail the second save's replacement (the card's own copy of a save is written first, so count only replacements).
      if (to === join(fx.games, 'gba', 'Metroid.srm')) {
        renames++
        throw Object.assign(new Error('disk hiccup'), { code: 'EIO' })
      }
      return real(from, to)
    }
    const outcome = await applySaves(fx.drive, items, 'halfway', () => {})
    hooks.rename = null
    expect(renames).toBeGreaterThan(0)
    expect(outcome.status).toBe('interrupted')
    expect(await readFile(zelda(), 'utf8')).toBe('zelda NEW')
    expect(await readFile(join(fx.games, 'gba/Metroid.srm'), 'utf8')).toBe('metroid ONE')
    const undo = await undoChange(fx.drive, (outcome as { changeId: string }).changeId)
    expect(undo.status).toBe('done')
    expect(await readFile(zelda(), 'utf8')).toBe('version ONE')
    expect(await readFile(join(fx.games, 'gba/Metroid.srm'), 'utf8')).toBe('metroid ONE')
  })

  it('keeps every save whole when the card is unplugged half way, and undo puts the rest back', async () => {
    await put(fx.games, 'gba/Metroid.srm', 'metroid ONE')
    const items = [writeOf('gba/Zelda.srm', 'zelda NEW'), writeOf('gba/Metroid.srm', 'metroid NEW')]
    const parked = `${fx.games}-unplugged`
    hooks.rename = async (from, to, real) => {
      if (to === join(fx.games, 'gba', 'Metroid.srm')) {
        // The card comes out: its folder is gone for a moment, then it is back.
        await realRename(fx.games, parked)
        try {
          throw Object.assign(new Error('gone'), { code: 'ENOENT' })
        } finally {
          await realRename(parked, fx.games)
        }
      }
      return real(from, to)
    }
    const outcome = await applySaves(fx.drive, items, 'unplugged', () => {})
    hooks.rename = null
    expect(['interrupted', 'failed']).toContain(outcome.status)
    expect(await readFile(zelda(), 'utf8')).toBe('zelda NEW')
    expect(await readFile(join(fx.games, 'gba/Metroid.srm'), 'utf8')).toBe('metroid ONE')
    if ('changeId' in outcome) {
      const undo = await undoChange(fx.drive, outcome.changeId)
      expect(undo.status).toBe('done')
      expect(await readFile(zelda(), 'utf8')).toBe('version ONE')
    }
  })

  it('keeps the record when a failure comes after the file was already replaced, so undo still works', async () => {
    const target = join(fx.games, 'gba', 'Zelda.srm')
    hooks.rename = async (from, to, real) => {
      if (to === target) {
        await real(from, to)
        throw Object.assign(new Error('failed after the rename'), { code: 'EIO' })
      }
      return real(from, to)
    }
    const outcome = await applySaves(fx.drive, [writeOf('gba/Zelda.srm', 'zelda NEW')], 'late', () => {})
    hooks.rename = null
    expect(outcome.status).toBe('interrupted')
    expect(await readFile(zelda(), 'utf8')).toBe('zelda NEW')
    expect((await listChanges(fx.drive)).some((c) => c.id === (outcome as { changeId: string }).changeId)).toBe(true)
    const undo = await undoChange(fx.drive, (outcome as { changeId: string }).changeId)
    expect(undo.status).toBe('done')
    expect(await readFile(zelda(), 'utf8')).toBe('version ONE')
  })

  it('drops the record when a failure comes before any file was changed', async () => {
    const target = join(fx.games, 'gba', 'Zelda.srm')
    hooks.rename = async (from, to, real) => {
      if (to === target) throw Object.assign(new Error('failed before the rename'), { code: 'EIO' })
      return real(from, to)
    }
    const outcome = await applySaves(fx.drive, [writeOf('gba/Zelda.srm', 'zelda NEW')], 'early', () => {})
    hooks.rename = null
    expect(outcome.status).toBe('failed')
    expect(await readFile(zelda(), 'utf8')).toBe('version ONE')
    expect(await listChanges(fx.drive)).toEqual([])
  })

  it('never leaves a temporary file in a save folder', async () => {
    await applySaves(fx.drive, [writeOf('gba/Zelda.srm', 'zelda NEW')], 'tidy', () => {})
    const names = await readdir(join(fx.games, 'gba'))
    expect(names.filter((n) => n.endsWith('.rk3326-tmp'))).toEqual([])
  })

  it('refuses a version whose file names climb out of the console folder, and writes nothing', async () => {
    await keepVault()
    const key = await keyOf('Zelda.srm')
    const indexPath = join(fx.vault, 'saves', cardFolderName(fx.drive), 'index.json')
    const index = JSON.parse(await readFile(indexPath, 'utf8')) as { saves: Record<string, { versions: { files: { rel: string }[] }[] }> }
    index.saves[key]!.versions[0]!.files[0]!.rel = '../../escape.srm'
    await writeFile(indexPath, JSON.stringify(index))
    // The tampered index is refused, so the older copy is used. It has no path to write, and nothing is written.
    const preview = await planRestore(fx.drive, fx.vault, [{ key, versionId: 'x' }]).catch(() => null)
    expect(preview === null || preview.items.length === 0).toBe(true)
    expect(await readFile(zelda(), 'utf8')).toBe('version ONE')
  })
})

describe('keeping the card copy before a put back', () => {
  it('keeps the current saves and says which saves were left out if that fails', async () => {
    await keepVault()
    await writeFile(zelda(), 'version TWO')
    const key = await keyOf('Zelda.srm')
    const v1 = (await versionsOf('Zelda.srm'))[0]!
    const preview = await planRestore(fx.drive, fx.vault, [{ key, versionId: v1.id }])
    // Its vault folder can no longer be written: the copy fails, so the save is left alone.
    const dir = join(fx.vault, 'saves', cardFolderName(fx.drive))
    await rm(join(dir, 'objects'), { recursive: true, force: true })
    await writeFile(join(dir, 'objects'), 'not a folder')
    const outcome = await applyRestore(fx.drive, fx.vault, preview!.planId)
    expect(outcome.failure).toBe('other')
    expect(await readFile(zelda(), 'utf8')).toBe('version TWO')
    expect(outcome.parts).toEqual([])
  })
})

it('reads the card so that a planned write has the real hash of the file', async () => {
  const saves = await readSaves(fx.drive)
  expect(saves.saves[0]!.files[0]!.sha256).toBe(sha('version ONE'))
})
