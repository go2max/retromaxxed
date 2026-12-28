import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { readdir, readFile, stat, truncate, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import * as yazl from 'yazl'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createBackup } from '../src/core/backup'
import { applyBackupRestore, planBackupRestore } from '../src/core/backup-restore'
import { listChanges, undoChange } from '../src/core/changes'
import { vaultIndexOf } from '../src/core/save-vault'
import { cardOf, cleanup, makeCard, put, type CardFixture } from './saves-helpers'

/* Putting saves back from a backup. Every card here is a fake under a temp folder. */

const sha = (text: string | Buffer) => createHash('sha256').update(text).digest('hex')

let fx: CardFixture
const STUDIO_FOLDER = '.rk3326-studio'

beforeEach(async () => {
  fx = await makeCard('Backup restore card')
  await put(fx.games, 'gba/Zelda.gba', 'rom')
  await put(fx.games, 'gba/Zelda.srm', 'version ONE')
  await put(fx.games, 'nes/Mario.sav', 'mario ONE')
})

afterEach(async () => {
  await cleanup(fx.root)
})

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

async function backupNow(): Promise<string> {
  const outcome = await createBackup(fx.drive, fx.vault)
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
    expect(zelda.newer).toBe(false)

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
    expect(mario.newer).toBe(false)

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
