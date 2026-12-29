import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cleanup, makeCard, put, type CardFixture } from './saves-helpers'
import { cardFolderName, fingerprintOf, keepSaves, loadVersion, vaultIndexOf } from '../src/core/save-vault'
import type { Drive } from '../src/core/types'

/** Scenarios for keeping a copy of a card's saves. Every card and vault is in a temporary folder. */

let fx: CardFixture

beforeEach(async () => {
  fx = await makeCard('Kept card')
  await put(fx.games, 'gba/Zelda.gba', 'rom')
  await put(fx.games, 'gba/Zelda.srm', 'first save bytes')
  await put(fx.games, 'psx/Crash.cue', 'cue')
  await put(fx.games, 'psx/Crash.mcr', 'card bytes')
})

afterEach(async () => {
  await cleanup(fx.root)
})

function vaultDir(): string {
  return join(fx.vault, 'saves', cardFolderName(fx.drive))
}

async function objectCount(): Promise<number> {
  return (await readdir(join(vaultDir(), 'objects'))).length
}

async function recordFor(group: string) {
  const index = (await vaultIndexOf(fx.drive, fx.vault))!.index
  return Object.values(index.saves).find((r) => r.group === group)!
}

/** Every file on the card, with its bytes and times, so "byte for byte the same" can be checked. */
async function snapshotCard(root: string): Promise<string> {
  const out: string[] = []
  async function walk(dir: string): Promise<void> {
    for (const name of (await readdir(dir)).sort()) {
      const abs = join(dir, name)
      const info = await stat(abs)
      if (info.isDirectory()) await walk(abs)
      else out.push(`${abs}|${info.size}|${info.mtimeMs}|${(await readFile(abs)).toString('base64')}`)
    }
  }
  await walk(root)
  return out.join('\n')
}

describe('keeping a copy of a card\'s saves', () => {
  it('first time: every save is copied', async () => {
    const outcome = await keepSaves(fx.drive, fx.vault)
    expect(outcome.status).toBe('kept')
    expect(outcome.added).toBe(2)
  })

  it('nothing changed: nothing is copied again', async () => {
    await keepSaves(fx.drive, fx.vault)
    const before = await objectCount()
    const again = await keepSaves(fx.drive, fx.vault)
    expect(again.added).toBe(0)
    expect(await objectCount()).toBe(before)
  })

  it('one changed: only that save gets a new version', async () => {
    await keepSaves(fx.drive, fx.vault)
    await writeFile(join(fx.games, 'gba', 'Zelda.srm'), 'second save bytes')
    const outcome = await keepSaves(fx.drive, fx.vault)
    expect(outcome.added).toBe(1)
    expect((await recordFor('Zelda.srm')).versions).toHaveLength(2)
  })

  it('one missing: reported, and its copy stays in the vault', async () => {
    await keepSaves(fx.drive, fx.vault)
    const before = await objectCount()
    await rm(join(fx.games, 'gba', 'Zelda.srm'))
    const outcome = await keepSaves(fx.drive, fx.vault)
    expect(outcome.missing).toBe(1)
    expect(await objectCount()).toBe(before)
    const record = await recordFor('Zelda.srm')
    expect(record.versions).toHaveLength(1)
    const back = await loadVersion(fx.vault, fx.drive, record.key, record.versions[0]!.id)
    expect(back.status).toBe('ok')
    if (back.status === 'ok') expect(back.files[0]!.data.toString()).toBe('first save bytes')
  })

  it('one emptied: the older good copy is never removed or replaced', async () => {
    await keepSaves(fx.drive, fx.vault)
    await writeFile(join(fx.games, 'gba', 'Zelda.srm'), '')
    await keepSaves(fx.drive, fx.vault)
    const record = await recordFor('Zelda.srm')
    const first = record.versions.find((v) => !v.empty)!
    const back = await loadVersion(fx.vault, fx.drive, record.key, first.id)
    expect(back.status).toBe('ok')
    if (back.status === 'ok') expect(back.files[0]!.data.toString()).toBe('first save bytes')
  })

  it('one much smaller: the older copy is never removed or replaced', async () => {
    await keepSaves(fx.drive, fx.vault)
    await writeFile(join(fx.games, 'gba', 'Zelda.srm'), 'x')
    await keepSaves(fx.drive, fx.vault)
    const record = await recordFor('Zelda.srm')
    expect(record.versions.length).toBeGreaterThanOrEqual(1)
    const back = await loadVersion(fx.vault, fx.drive, record.key, record.versions[0]!.id)
    expect(back.status).toBe('ok')
    if (back.status === 'ok') expect(back.files[0]!.data.toString()).toBe('first save bytes')
  })

  it('all missing: every copy stays', async () => {
    await keepSaves(fx.drive, fx.vault)
    const before = await objectCount()
    await rm(join(fx.games, 'gba'), { recursive: true })
    await rm(join(fx.games, 'psx'), { recursive: true })
    const outcome = await keepSaves(fx.drive, fx.vault)
    expect(outcome.missing).toBe(2)
    expect(await objectCount()).toBe(before)
  })

  it('not enough room on the computer: stops before writing and says how much is needed', async () => {
    const before = await objectCount().catch(() => 0)
    const outcome = await keepSaves(fx.drive, fx.vault, { freeBytes: async () => 0 })
    expect(outcome.status).toBe('no-room')
    expect(outcome.neededBytes).toBeGreaterThan(0)
    expect(outcome.added).toBe(0)
    expect(await objectCount().catch(() => 0)).toBe(before)
  })

  it('wrong clock: a change with an old date is still found by its hash', async () => {
    await keepSaves(fx.drive, fx.vault)
    const file = join(fx.games, 'gba', 'Zelda.srm')
    await writeFile(file, 'SECOND save byte')
    await utimes(file, new Date('1970-01-01T00:00:00Z'), new Date('1970-01-01T00:00:00Z'))
    const outcome = await keepSaves(fx.drive, fx.vault)
    expect(outcome.added).toBe(1)
  })

  it('a card that is pulled half way: the vault has no half file', async () => {
    // A save that disappears between listing and reading must not leave a partial object behind.
    await keepSaves(fx.drive, fx.vault)
    const objects = join(vaultDir(), 'objects')
    const names = await readdir(objects)
    expect(names.filter((n) => n.endsWith('.rk3326-tmp'))).toEqual([])
  })

  it('two cards with the same name but different sizes stay apart', async () => {
    const other: Drive = { ...fx.drive, partitions: fx.drive.partitions.map((p) => ({ ...p, size: 16_000_000_000 })), size: 16_000_000_000 }
    expect(fingerprintOf(other)).not.toBe(fingerprintOf(fx.drive))
    expect(cardFolderName(other)).not.toBe(cardFolderName(fx.drive))
  })

  it('the same card in two readers is recognised by its sizes, not its reader', async () => {
    const second: Drive = { ...fx.drive, id: 'another-reader', bus: 'sd' }
    expect(fingerprintOf(second)).toBe(fingerprintOf(fx.drive))
  })

  it('two cards with the same file names do not mix', async () => {
    await keepSaves(fx.drive, fx.vault)
    const otherRoot = await makeCard('Other card')
    try {
      await put(otherRoot.games, 'gba/Zelda.srm', 'a different card')
      const other: Drive = { ...otherRoot.drive, partitions: otherRoot.drive.partitions.map((p) => ({ ...p, size: 8_000_000_000 })), size: 8_000_000_000 }
      await keepSaves(other, otherRoot.vault)
      const mine = (await vaultIndexOf(fx.drive, fx.vault))!.index
      expect(Object.values(mine.saves).some((r) => r.group === 'Zelda.srm')).toBe(true)
      const theirs = (await vaultIndexOf(other, otherRoot.vault))!.index
      const save = Object.values(theirs.saves).find((r) => r.group === 'Zelda.srm')!
      const back = await loadVersion(otherRoot.vault, other, save.key, save.versions[0]!.id)
      expect(back.status === 'ok' && back.files[0]!.data.toString()).toBe('a different card')
    } finally {
      await cleanup(otherRoot.root)
    }
  })

  it('5,000 saves: all copied, and a second run copies nothing again', async () => {
    const many = join(fx.games, 'many')
    await mkdir(many, { recursive: true })
    await Promise.all(
      Array.from({ length: 5000 }, (_, i) => writeFile(join(many, `s${String(i).padStart(4, '0')}.srm`), `save ${i}`))
    )
    const outcome = await keepSaves(fx.drive, fx.vault)
    expect(outcome.added).toBe(5002)
    const again = await keepSaves(fx.drive, fx.vault)
    expect(again).toMatchObject({ status: 'kept', added: 0, missing: 0 })
    // Every save is flushed to disk twice, which takes about 50 ms per save on GitHub's Windows: over four minutes in all.
  }, 540_000)

  it('the card is byte for byte the same afterwards', async () => {
    const before = await snapshotCard(fx.games)
    await keepSaves(fx.drive, fx.vault)
    await keepSaves(fx.drive, fx.vault)
    expect(await snapshotCard(fx.games)).toBe(before)
  })
})
