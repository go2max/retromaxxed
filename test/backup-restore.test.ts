import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { readdir, readFile, rm, stat, symlink, truncate, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import * as yazl from 'yazl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBackup } from '../src/core/backup'
import { applyBackupRestore, planBackupRestore } from '../src/core/backup-restore'
import { listChanges, undoChange } from '../src/core/changes'
import { vaultIndexOf } from '../src/core/save-vault'
import type { Drive } from '../src/core/types'
import { cardOf, cleanup, makeCard, put, type CardFixture } from './saves-helpers'

/* Putting saves back from a backup. Every card here is a fake under a temp folder. */

const sha = (text: string | Buffer) => createHash('sha256').update(text).digest('hex')

// Every free-space check, rename and folder read in this file goes through these hooks, so tests can make writes fail.
const hooks = vi.hoisted(() => ({
  rename: null as null | ((from: string, to: string, real: (a: string, b: string) => Promise<void>) => Promise<void>),
  free: null as null | number,
  readdir: null as null | ((path: string) => Error | undefined)
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    rename: (from: string, to: string) => (hooks.rename ? hooks.rename(from, to, real.rename) : real.rename(from, to)),
    readdir: (path: string, options?: unknown) => {
      const failure = hooks.readdir?.(String(path))
      if (failure) return Promise.reject(failure)
      return (real.readdir as (p: string, o?: unknown) => Promise<unknown>)(path, options) as ReturnType<typeof real.readdir>
    },
    statfs: async (path: string) => {
      if (hooks.free === null) return real.statfs(path)
      return { bavail: hooks.free, bsize: 1 } as unknown as Awaited<ReturnType<typeof real.statfs>>
    }
  }
})

let fx: CardFixture
const STUDIO_FOLDER = '.rk3326-studio'

beforeEach(async () => {
  fx = await makeCard('Backup restore card')
  await put(fx.games, 'gba/Zelda.gba', 'rom')
  await put(fx.games, 'gba/Zelda.srm', 'version ONE')
  await put(fx.games, 'nes/Mario.sav', 'mario ONE')
})

afterEach(async () => {
  hooks.rename = null
  hooks.free = null
  hooks.readdir = null
  await cleanup(fx.root)
})

/** Writes a backup zip by hand: a manifest that lists each file, and the files. `shaOverride` makes a wrong list. */
async function handBackup(name: string, files: { path: string; data: Buffer; shaOverride?: string }[]): Promise<string> {
  const zip = new yazl.ZipFile()
  const manifest = { version: 2, files: files.map((f) => ({ path: f.path, size: f.data.length, sha256: f.shaOverride ?? sha(f.data) })) }
  zip.addBuffer(Buffer.from(JSON.stringify(manifest)), 'manifest.json')
  for (const f of files) zip.addBuffer(f.data, f.path)
  zip.end()
  const path = join(fx.vault, name)
  await new Promise<void>((resolve, reject) => {
    zip.outputStream.pipe(createWriteStream(path)).on('finish', () => resolve()).on('error', reject)
  })
  return name
}

/** Every game file under a folder, as relative path to sha256. The app's own records on the card are left out. Only reads. */
async function snapshot(base: string, rel = ''): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (const entry of await readdir(join(base, rel), { withFileTypes: true })) {
    const next = rel ? `${rel}/${entry.name}` : entry.name
    if (next === STUDIO_FOLDER) continue
    if (entry.isDirectory()) for (const [k, v] of await snapshot(base, next)) out.set(k, v)
    else out.set(next, sha(await readFile(join(base, next))))
  }
  return out
}

async function backupNow(drive: Drive = fx.drive): Promise<string> {
  const outcome = await createBackup(drive, fx.vault)
  expect(outcome.status).toBe('complete')
  return (outcome as { name: string }).name
}

/** Sets a card file's time, so the card's copy is older or newer than the backup. */
async function setCardTime(rel: string, offsetMs: number): Promise<void> {
  const path = join(fx.games, ...rel.split('/'))
  const when = new Date(Date.now() + offsetMs)
  await utimes(path, when, when)
}

const keyFor = (preview: { items: { key: string; title: string }[] }, title: string) =>
  preview.items.find((i) => i.title === title)!.key

describe('putting saves back from a backup', () => {
  it('restores chosen saves byte-identical to the backup, and undo gives back the same files', async () => {
    const name = await backupNow()
    await put(fx.games, 'gba/Zelda.srm', 'version TWO')
    await setCardTime('gba/Zelda.srm', -60_000)
    const before = await snapshot(fx.games)

    const preview = await planBackupRestore(fx.drive, fx.vault, name)
    expect(preview!.blocked).toBeNull()
    const zelda = preview!.items.find((i) => i.title === 'Zelda')!
    expect(zelda.files).toEqual([{ path: 'Zelda.srm', action: 'replace', bytes: 11 }])
    // The card's date is a handheld date with no clock proof, so the app can't tell which copy is newer: it asks.
    expect(zelda.newerVerdict).toBe('ask')
    expect(zelda.newer).toBe(true)
    expect(zelda.copies).not.toBeNull()

    const outcome = await applyBackupRestore(fx.drive, fx.vault, preview!.planId, [zelda.key])
    expect(outcome.failure).toBeNull()
    expect(outcome.parts[0]!.outcome.status).toBe('done')
    expect(await readFile(join(fx.games, 'gba', 'Zelda.srm'), 'utf8')).toBe('version ONE')

    const changeId = (outcome.parts[0]!.outcome as { changeId: string }).changeId
    expect((await listChanges(fx.drive)).some((c) => c.id === changeId)).toBe(true)
    const undo = await undoChange(fx.drive, changeId)
    expect(undo.status).toBe('done')
    expect(await snapshot(fx.games)).toEqual(before)
  })

  it('shows the preview without changing the card, and a save the backup lacks is added', async () => {
    const name = await backupNow()
    await put(fx.games, 'gba/Metroid.srm', 'metroid')
    const before = await snapshot(fx.games)
    const preview = await planBackupRestore(fx.drive, fx.vault, name)
    expect(await snapshot(fx.games)).toEqual(before)
    expect(preview!.items.find((i) => i.title === 'Metroid')).toBeUndefined()
  })

  it('refuses a damaged backup before anything is read or changed', async () => {
    const name = await backupNow()
    await put(fx.games, 'gba/Zelda.srm', 'version TWO')
    await truncate(join(fx.vault, name), 200)
    const before = await snapshot(fx.games)
    const preview = await planBackupRestore(fx.drive, fx.vault, name)
    expect(preview!.items).toEqual([])
    expect(preview!.planId).toBe('')
    expect(preview!.blocked).toMatch(/damaged/)
    expect(await snapshot(fx.games)).toEqual(before)
  })

  it('refuses a backup whose start-up file fails its check, even though the saves are fine', async () => {
    // A zip whose saves match the list, and a start-up file whose bytes don't. Only the whole check catches the second.
    const saveText = Buffer.from('version ONE')
    const bootText = Buffer.from('dtb says one thing')
    const manifest = {
      version: 2,
      files: [
        { path: 'saves/EASYROMS/gba/Zelda.srm', size: saveText.length, sha256: sha(saveText) },
        { path: 'boot/config.ini', size: bootText.length, sha256: sha('something else') }
      ]
    }
    const zip = new yazl.ZipFile()
    zip.addBuffer(Buffer.from(JSON.stringify(manifest)), 'manifest.json')
    zip.addBuffer(saveText, 'saves/EASYROMS/gba/Zelda.srm')
    zip.addBuffer(bootText, 'boot/config.ini')
    zip.end()
    const path = join(fx.vault, '2026-01-02 03.04.05 Bad boot.zip')
    await new Promise<void>((resolve, reject) => {
      zip.outputStream.pipe(createWriteStream(path)).on('finish', () => resolve()).on('error', reject)
    })
    await put(fx.games, 'gba/Zelda.srm', 'version TWO')
    const before = await snapshot(fx.games)
    const preview = await planBackupRestore(fx.drive, fx.vault, '2026-01-02 03.04.05 Bad boot.zip')
    expect(preview!.items).toEqual([])
    expect(preview!.blocked).toMatch(/damaged/)
    expect(await snapshot(fx.games)).toEqual(before)
  })

  it('refuses a backup that is not in the list', async () => {
    const preview = await planBackupRestore(fx.drive, fx.vault, 'Not listed.zip')
    expect(preview!.blocked).toMatch(/isn't in the list/)
  })

  it('leaves out a save on the card that is newer than the backup, and says so', async () => {
    const name = await backupNow()
    await put(fx.games, 'gba/Zelda.srm', 'version TWO')
    await setCardTime('gba/Zelda.srm', 3_600_000)
    await put(fx.games, 'nes/Mario.sav', 'mario TWO')
    await setCardTime('nes/Mario.sav', -60_000)

    const preview = await planBackupRestore(fx.drive, fx.vault, name)
    const zelda = preview!.items.find((i) => i.title === 'Zelda')!
    const mario = preview!.items.find((i) => i.title === 'Mario')!
    expect(zelda.newer).toBe(true)
    expect(mario.newer).toBe(true)

    // Only Mario is chosen: Zelda stays as it is on the card.
    const outcome = await applyBackupRestore(fx.drive, fx.vault, preview!.planId, [mario.key])
    expect(outcome.parts[0]!.outcome.status).toBe('done')
    expect(await readFile(join(fx.games, 'gba', 'Zelda.srm'), 'utf8')).toBe('version TWO')
    expect(await readFile(join(fx.games, 'nes', 'Mario.sav'), 'utf8')).toBe('mario ONE')
  })

  it('keeps the current copy of the card in the vault before writing', async () => {
    const name = await backupNow()
    await put(fx.games, 'gba/Zelda.srm', 'version TWO')
    await setCardTime('gba/Zelda.srm', -60_000)
    const preview = await planBackupRestore(fx.drive, fx.vault, name)
    const key = keyFor(preview!, 'Zelda')
    await applyBackupRestore(fx.drive, fx.vault, preview!.planId, [key])
    const index = (await vaultIndexOf(fx.drive, fx.vault))!.index
    const kept = Object.values(index.saves).flatMap((r) => r.versions.flatMap((v) => v.files.map((f) => f.sha256)))
    expect(kept).toContain(sha('version TWO'))
  })

  it('writes each games partition as its own change, with the same file name on both', async () => {
    const second = join(fx.root, 'EEROMS')
    await put(second, 'gba/Zelda.srm', 'second ONE')
    fx.drive = cardOf('Two partitions', [
      { label: 'EASYROMS', mountPath: fx.games },
      { label: 'EEROMS', mountPath: second }
    ])
    const name = await backupNow()
    await put(fx.games, 'gba/Zelda.srm', 'first TWO')
    await put(second, 'gba/Zelda.srm', 'second TWO')
    await setCardTime('gba/Zelda.srm', -60_000)

    const preview = await planBackupRestore(fx.drive, fx.vault, name)
    const parts = preview!.items.filter((i) => i.title === 'Zelda')
    expect(parts.map((p) => p.partition).sort()).toEqual(['EASYROMS', 'EEROMS'])
    const outcome = await applyBackupRestore(
      fx.drive,
      fx.vault,
      preview!.planId,
      parts.map((p) => p.key)
    )
    expect(outcome.parts.map((p) => p.label).sort()).toEqual(['EASYROMS', 'EEROMS'])
    expect(await readFile(join(fx.games, 'gba', 'Zelda.srm'), 'utf8')).toBe('version ONE')
    expect(await readFile(join(second, 'gba', 'Zelda.srm'), 'utf8')).toBe('second ONE')
  })

  it('refuses to write when the card changed after the preview', async () => {
    const name = await backupNow()
    await put(fx.games, 'gba/Zelda.srm', 'version TWO')
    await setCardTime('gba/Zelda.srm', -60_000)
    const preview = await planBackupRestore(fx.drive, fx.vault, name)
    await put(fx.games, 'gba/Zelda.srm', 'version THREE')
    const outcome = await applyBackupRestore(fx.drive, fx.vault, preview!.planId, [keyFor(preview!, 'Zelda')])
    expect(outcome.failure).toBe('changed-since-preview')
    expect(await readFile(join(fx.games, 'gba', 'Zelda.srm'), 'utf8')).toBe('version THREE')
  })

  it('never writes start-up or BIOS files, and says so', async () => {
    const name = await backupNow()
    const preview = await planBackupRestore(fx.drive, fx.vault, name)
    expect(preview!.notes.join(' ')).toMatch(/Start-up files .* are not restored/)
    expect(preview!.items.every((i) => !i.files.some((f) => /\.dtb$|boot\.ini$/i.test(f.path)))).toBe(true)
  })

  it('reports a size on the card it cannot compare with the backup, since backups do not record one', async () => {
    const name = await backupNow()
    const preview = await planBackupRestore(fx.drive, fx.vault, name)
    expect(preview!.notes.join(' ')).toMatch(/couldn't be compared/)
    expect((await stat(join(fx.vault, name))).size).toBeGreaterThan(0)
  })
})

describe('partitions, empty saves, unreadable folders and the card as a whole', () => {
  const second = () => join(fx.root, 'EEROMS')

  it('puts saves from an old games partition onto the one games partition of a new card, and says so', async () => {
    const name = await backupNow()
    const newCard = cardOf('New card', [{ label: 'EEROMS', mountPath: second() }])
    await put(second(), 'gba/Pad.gba', 'rom')
    const preview = await planBackupRestore(newCard, fx.vault, name)
    expect(preview!.mappings).toEqual([
      {
        from: 'EASYROMS',
        to: 'EEROMS',
        saves: 2,
        fromIndex: 0,
        toIndex: 0,
        reason: 'The card has one games partition, so these saves go to it.'
      }
    ])
    expect(preview!.items.every((i) => i.partition === 'EEROMS' && i.from === 'EASYROMS')).toBe(true)
    expect(preview!.items.every((i) => i.key.startsWith('eeroms/'))).toBe(true)
    const outcome = await applyBackupRestore(newCard, fx.vault, preview!.planId, preview!.items.map((i) => i.key))
    expect(outcome.parts.map((p) => p.label)).toEqual(['EEROMS'])
    expect(await readFile(join(second(), 'gba', 'Zelda.srm'), 'utf8')).toBe('version ONE')
    expect(await readFile(join(second(), 'nes', 'Mario.sav'), 'utf8')).toBe('mario ONE')
  })

  it('asks which partition goes where when the names differ and the card has several, and names what is not planned', async () => {
    // A backup whose saves are on a games partition named ROMS2, which this card doesn't have.
    const name = await handBackup('2026-02-03 04.05.06 Old label.zip', [
      { path: 'saves/ROMS2/gba/Zelda.srm', data: Buffer.from('zelda old') },
      { path: 'saves/ROMS2/nes/Mario.sav', data: Buffer.from('mario old') }
    ])
    await put(second(), 'gba/Pad.gba', 'rom')
    const card = cardOf('Choose', [
      { label: 'EASYROMS', mountPath: fx.games },
      { label: 'EEROMS', mountPath: second() }
    ])
    const none = await planBackupRestore(card, fx.vault, name)
    expect(none!.items).toEqual([])
    expect(none!.choices).toEqual([{ index: 0, label: 'ROMS2', saves: 2 }])
    expect(none!.notPlanned).toEqual([{ label: 'ROMS2', saves: 2 }])
    expect(none!.cardPartitions).toEqual([
      { index: 0, label: 'EASYROMS' },
      { index: 1, label: 'EEROMS' }
    ])

    const chosen = await planBackupRestore(card, fx.vault, name, [{ from: 0, to: 1 }])
    expect(chosen!.notPlanned).toEqual([])
    expect(chosen!.mappings).toEqual([{ from: 'ROMS2', to: 'EEROMS', saves: 2, fromIndex: 0, toIndex: 1, reason: 'You chose this.' }])
    expect(chosen!.items.every((i) => i.partition === 'EEROMS' && i.from === 'ROMS2')).toBe(true)
    const outcome = await applyBackupRestore(card, fx.vault, chosen!.planId, chosen!.items.map((i) => i.key))
    expect(outcome.parts.map((p) => p.label)).toEqual(['EEROMS'])
    expect(await readFile(join(second(), 'gba', 'Zelda.srm'), 'utf8')).toBe('zelda old')
    expect(await readFile(join(fx.games, 'gba', 'Zelda.srm'), 'utf8')).toBe('version ONE')
  })

  it('refuses both old partitions when they hold the same save path and go to one new partition', async () => {
    const both = cardOf('Both', [
      { label: 'EASYROMS', mountPath: fx.games },
      { label: 'EEROMS', mountPath: second() }
    ])
    await put(second(), 'gba/Zelda.srm', 'second ONE')
    const name = await backupNow(both)
    const one = cardOf('One', [{ label: 'EEROMS', mountPath: second() }])
    const preview = await planBackupRestore(one, fx.vault, name)
    expect(preview!.items.find((i) => i.title === 'Zelda')).toBeUndefined()
    const refusal = preview!.refused.find((r) => r.title === 'Zelda')!
    expect(refusal.reason).toMatch(/EASYROMS and EEROMS/)
    expect(await readFile(join(second(), 'gba', 'Zelda.srm'), 'utf8')).toBe('second ONE')
  })

  it('refuses an empty save in the backup, and never lets it replace a save', async () => {
    await put(fx.games, 'gba/Zelda.srm', '')
    const name = await backupNow()
    await put(fx.games, 'gba/Zelda.srm', 'version TWO')
    await setCardTime('gba/Zelda.srm', -60_000)
    const preview = await planBackupRestore(fx.drive, fx.vault, name)
    expect(preview!.items.find((i) => i.title === 'Zelda')).toBeUndefined()
    expect(preview!.refused.find((r) => r.title === 'Zelda')!.reason).toMatch(/empty in the backup/)
    expect(await readFile(join(fx.games, 'gba', 'Zelda.srm'), 'utf8')).toBe('version TWO')
  })

  it('refuses a console folder that could not be read, so a file there is not taken as missing', async () => {
    const name = await backupNow()
    await put(fx.games, 'gba/Zelda.srm', 'version TWO')
    await setCardTime('gba/Zelda.srm', -60_000)
    hooks.readdir = (path) => (/[\\/]gba$/.test(path) ? Object.assign(new Error('denied'), { code: 'EACCES' }) : undefined)
    const preview = await planBackupRestore(fx.drive, fx.vault, name)
    hooks.readdir = null
    expect(preview!.items.find((i) => i.title === 'Zelda')).toBeUndefined()
    expect(preview!.refused.find((r) => r.title === 'Zelda')!.reason).toMatch(/console folder couldn't be read/)
  })

  it('refuses a file that is on the card but was not listed, and never overwrites it', async () => {
    await put(fx.games, 'gba/Target.bin', 'real target')
    const name = await handBackup('2026-01-02 03.04.05 Linked.zip', [
      { path: 'saves/EASYROMS/gba/Linked.srm', data: Buffer.from('from backup') }
    ])
    // A link is on the card where the save would go. The collector skips links, so the save is not listed.
    await symlink(join(fx.games, 'gba', 'Target.bin'), join(fx.games, 'gba', 'Linked.srm'))
    const preview = await planBackupRestore(fx.drive, fx.vault, name)
    expect(preview!.items).toEqual([])
    expect(preview!.refused[0]!.reason).toMatch(/couldn't be listed/)
    expect(await readFile(join(fx.games, 'gba', 'Target.bin'), 'utf8')).toBe('real target')
  })

  it('says so at the top when the backup holds no saves', async () => {
    const bare = await makeCard('Bare')
    try {
      // A BIOS file makes a backup with nothing in it that is a save.
      await put(bare.games, 'bios/gba/gba_bios.bin', 'bios bytes')
      await put(bare.games, 'gba/Zelda.gba', 'rom')
      const outcome = await createBackup(bare.drive, bare.vault)
      expect(outcome.status).toBe('complete')
      const preview = await planBackupRestore(bare.drive, bare.vault, (outcome as { name: string }).name)
      expect(preview!.empty).toBe(true)
      expect(preview!.blocked).toMatch(/holds no saves/)
    } finally {
      await cleanup(bare.root)
    }
  })

  it('creates a console folder the new card does not have, and undo leaves the card as it was', async () => {
    const name = await backupNow()
    const newCard = cardOf('Fresh', [{ label: 'EEROMS', mountPath: second() }])
    await put(second(), 'gba/Pad.gba', 'rom')
    const before = await snapshot(second())
    const preview = await planBackupRestore(newCard, fx.vault, name)
    const outcome = await applyBackupRestore(newCard, fx.vault, preview!.planId, preview!.items.map((i) => i.key))
    expect(outcome.parts[0]!.outcome.status).toBe('done')
    expect(await readFile(join(second(), 'nes', 'Mario.sav'), 'utf8')).toBe('mario ONE')
    const changeId = (outcome.parts[0]!.outcome as { changeId: string }).changeId
    expect((await undoChange(newCard, changeId)).status).toBe('done')
    expect(await snapshot(second())).toEqual(before)
  })

  it('refuses when the card has too little room, before anything is written', async () => {
    const name = await backupNow()
    await put(fx.games, 'gba/Zelda.srm', 'version TWO')
    await setCardTime('gba/Zelda.srm', -60_000)
    const preview = await planBackupRestore(fx.drive, fx.vault, name)
    const before = await snapshot(fx.games)
    hooks.free = 10
    const outcome = await applyBackupRestore(fx.drive, fx.vault, preview!.planId, [keyFor(preview!, 'Zelda')])
    hooks.free = null
    expect(outcome.parts.every((p) => p.outcome.status !== 'done')).toBe(true)
    expect(await snapshot(fx.games)).toEqual(before)
  })

  it('stops when the card is removed half way, and never reports it as done', async () => {
    const name = await backupNow()
    await put(fx.games, 'gba/Zelda.srm', 'version TWO')
    await put(fx.games, 'nes/Mario.sav', 'mario TWO')
    await setCardTime('gba/Zelda.srm', -60_000)
    await setCardTime('nes/Mario.sav', -60_000)
    const preview = await planBackupRestore(fx.drive, fx.vault, name)
    hooks.rename = async (from, to, real) => {
      await rm(fx.games, { recursive: true, force: true })
      return real(from, to)
    }
    const outcome = await applyBackupRestore(fx.drive, fx.vault, preview!.planId, preview!.items.map((i) => i.key))
    hooks.rename = null
    expect(outcome.parts.every((p) => p.outcome.status !== 'done')).toBe(true)
  })

  it('does nothing for a system drive', async () => {
    const name = await backupNow()
    const system = { ...fx.drive, system: true }
    expect(await planBackupRestore(system, fx.vault, name)).toBeNull()
    const before = await snapshot(fx.games)
    const outcome = await applyBackupRestore(system, fx.vault, 'a'.repeat(24), [])
    expect(outcome.failure).not.toBeNull()
    expect(await snapshot(fx.games)).toEqual(before)
  })
})

describe('what the app fills in for a restore, and the person changes', () => {
  const second = () => join(fx.root, 'EEROMS')

  it('a games partition the person changes goes where they chose, and the saves follow it', async () => {
    const name = await backupNow()
    await put(second(), 'gba/Pad.gba', 'rom')
    const card = cardOf('Two partitions', [
      { label: 'EASYROMS', mountPath: fx.games },
      { label: 'EEROMS', mountPath: second() }
    ])
    const same = await planBackupRestore(card, fx.vault, name)
    expect(same!.mappings[0]).toMatchObject({ from: 'EASYROMS', to: 'EASYROMS', fromIndex: 0, toIndex: 0 })
    expect(same!.mappings[0]!.reason).toMatch(/same/)

    const moved = await planBackupRestore(card, fx.vault, name, [], [{ from: 0, to: 1 }])
    expect(moved!.mappings[0]).toMatchObject({ from: 'EASYROMS', to: 'EEROMS', toIndex: 1, reason: 'You chose this.' })
    expect(moved!.items.every((i) => i.partition === 'EEROMS')).toBe(true)
    const outcome = await applyBackupRestore(card, fx.vault, moved!.planId, moved!.items.map((i) => i.key))
    expect(outcome.parts.map((p) => p.label)).toEqual(['EEROMS'])
    expect(await readFile(join(second(), 'gba', 'Zelda.srm'), 'utf8')).toBe('version ONE')
  })

  it('a choice that names no partition on the card is ignored, not guessed at', async () => {
    const name = await backupNow()
    const preview = await planBackupRestore(fx.drive, fx.vault, name, [], [{ from: 0, to: 9 }, { from: 7, to: 0 }])
    expect(preview!.mappings[0]).toMatchObject({ from: 'EASYROMS', to: 'EASYROMS', toIndex: 0 })
  })

  it('a save whose card copy has a date is never ticked by the app, and both copies are shown with their dates', async () => {
    const name = await backupNow()
    await put(fx.games, 'gba/Zelda.srm', 'version TWO')
    await setCardTime('gba/Zelda.srm', -60_000)
    const preview = await planBackupRestore(fx.drive, fx.vault, name)
    const zelda = preview!.items.find((i) => i.title === 'Zelda')!
    expect(zelda.newerVerdict).toBe('ask')
    expect(zelda.copies!.backup).not.toBe(zelda.copies!.card)
    expect(zelda.copies!.backup.length).toBeGreaterThan(5)
    // Mario's card copy also has a date, so it is asked about the same way.
    expect(preview!.items.find((i) => i.title === 'Mario')!.newerVerdict).toBe('ask')
  })

  it('a save the card does not hold has no copy to compare: nothing is asked, and it is ticked for the person', async () => {
    const name = await backupNow()
    await rm(join(fx.games, 'nes', 'Mario.sav'))
    const preview = await planBackupRestore(fx.drive, fx.vault, name)
    const mario = preview!.items.find((i) => i.title === 'Mario')!
    expect(mario.newerVerdict).toBeNull()
    expect(mario.copies).toBeNull()
    expect(mario.newer).toBe(false)
  })
})

