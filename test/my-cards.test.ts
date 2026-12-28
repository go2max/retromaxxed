import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  applySnapshot,
  cleanName,
  forgetCard,
  identify,
  loadCards,
  mayBeRemembered,
  newRecord,
  overlap,
  saveCard,
  saveClashes,
  searchGames,
  setMergedAside,
  takeSnapshot,
  type RememberedCard,
  type Snapshot
} from '../src/core/my-cards'
import { makeSampleCard } from '../src/core/sample'
import { fingerprintOf } from '../src/core/save-vault'
import type { Drive } from '../src/core/types'

let root = ''
let drive: Drive

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'my-cards-'))
  drive = await makeSampleCard(join(root, 'card'))
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

/** A snapshot built by hand, so identity and search can be tested without a card. */
function snap(over: Omit<Partial<Snapshot>, 'games' | 'consoles'> & { games?: string[]; consoles?: string[] } = {}): Snapshot {
  const consoles = (over.consoles ?? ['gba']).map((folder) => ({ folder, name: folder.toUpperCase(), games: 1, bytes: 10 }))
  const games = (over.games ?? ['gba/a.gba']).map((file) => ({ console: file.split('/')[0]!, file, bytes: 10 }))
  return {
    fingerprint: over.fingerprint === undefined ? 'fp-one' : over.fingerprint,
    sizeBytes: 64e9,
    kind: 'both',
    consoles,
    games,
    saves: over.saves ?? [],
    complete: over.complete ?? true,
    problems: over.problems ?? []
  }
}

function record(id: string, name: string, s: Snapshot): RememberedCard {
  return newRecord(s, name, null, new Date('2026-12-01T10:00:00Z'), id)
}

/** Every file's path and bytes under a folder, so a card can be shown unchanged. */
async function treeHash(dir: string): Promise<string> {
  const hash = createHash('sha256')
  const walk = async (folder: string, prefix: string): Promise<void> => {
    const names = (await readdir(folder)).sort()
    for (const name of names) {
      const path = `${folder}/${name}`
      const info = await stat(path)
      hash.update(`${prefix}${name}\n${info.size}\n${info.mtimeMs}\n`)
      if (info.isDirectory()) await walk(path, `${prefix}${name}/`)
      else hash.update(await readFile(path))
    }
  }
  await walk(dir, '')
  return hash.digest('hex')
}

describe('reading a card', () => {
  it('lists the consoles, games and saves of a sample card, and says it is complete', async () => {
    const s = await takeSnapshot(drive)
    expect(s.complete).toBe(true)
    expect(s.problems).toEqual([])
    expect(s.kind).toBe('both')
    expect(s.games.length).toBeGreaterThan(0)
    expect(s.consoles.length).toBeGreaterThan(0)
    expect(s.fingerprint).toMatch(/^[0-9a-f]{12}$/)
  })

  it('changes nothing on the card, byte for byte, when it is read and remembered', async () => {
    const before = await treeHash(drive.partitions.find((p) => p.mountPath)!.mountPath!.replace(/[\\/][^\\/]+$/, ''))
    const dir = join(root, 'records-a')
    const s = await takeSnapshot(drive)
    await saveCard(dir, newRecord(s, 'Sample', null, new Date()))
    await loadCards(dir)
    const after = await treeHash(drive.partitions.find((p) => p.mountPath)!.mountPath!.replace(/[\\/][^\\/]+$/, ''))
    expect(after).toBe(before)
  })

  it('marks a read as incomplete when the games partition has gone, and never calls it empty', async () => {
    const gone = { ...drive, partitions: drive.partitions.map((p) => (p.label === 'EASYROMS' ? { ...p, mountPath: join(root, 'no-such-folder') } : p)) }
    const s = await takeSnapshot(gone)
    expect(s.complete).toBe(false)
    expect(s.problems.length).toBeGreaterThan(0)
  })

  it('keeps the old record when a later read did not finish, and marks it unfinished', async () => {
    const full = await takeSnapshot(drive)
    const card = newRecord(full, 'Sample', null, new Date('2026-12-01T10:00:00Z'))
    const half = snap({ complete: false, games: [], problems: ['The games couldn\'t be listed. The card may have been taken out.'] })
    const next = applySnapshot(card, half, new Date('2026-12-20T10:00:00Z'))
    expect(next.lastUpdate).toBe('unfinished')
    expect(next.lastSeen).toBe(card.lastSeen)
    expect(next.snapshot.games).toEqual(full.games)
    expect(next.snapshot.problems[0]).toMatch(/taken out/)
  })
})

describe('a changed card', () => {
  it('shows the new contents after it is plugged in again, with the new last-seen date', () => {
    const card = record('0123456789abcdef', 'Drawer', snap({ games: ['gba/a.gba'] }))
    const later = new Date('2026-12-25T08:00:00Z')
    const next = applySnapshot(card, snap({ games: ['gba/a.gba', 'gba/new.gba'] }), later)
    expect(next.lastUpdate).toBe('complete')
    expect(next.lastSeen).toBe(later.toISOString())
    expect(next.snapshot.games.map((g) => g.file)).toEqual(['gba/a.gba', 'gba/new.gba'])
    expect(next.rememberedAt).toBe(card.rememberedAt)
  })
})

describe('which card is it', () => {
  it('finds a card that is not remembered yet as new', () => {
    expect(identify([], snap()).kind).toBe('new')
  })

  it('accepts a fingerprint match whose contents overlap by at least half', () => {
    const card = record('0123456789abcdef', 'Old', snap({ games: ['gba/a.gba', 'gba/b.gba'] }))
    const now = snap({ games: ['gba/a.gba', 'gba/b.gba', 'gba/c.gba'] })
    expect(identify([card], now)).toEqual({ kind: 'same', card })
  })

  it('asks, and does not merge, when the fingerprint fits but most games differ', () => {
    const card = record('0123456789abcdef', 'Old', snap({ games: ['gba/a.gba', 'gba/b.gba', 'gba/c.gba', 'gba/d.gba'] }))
    const now = snap({ games: ['gba/x.gba', 'gba/y.gba', 'gba/z.gba', 'gba/a.gba'] })
    const result = identify([card], now)
    expect(result.kind).toBe('ask')
    if (result.kind === 'ask') expect(result.candidates).toEqual([card])
  })

  it('asks, listing both, when two remembered cards fit the same fingerprint', () => {
    const a = record('0123456789abcdef', 'Drawer', snap())
    const b = record('fedcba9876543210', 'Desk', snap())
    const result = identify([a, b], snap())
    expect(result.kind).toBe('ask')
    if (result.kind === 'ask') {
      expect(result.reason).toBe('several-fit')
      expect(result.candidates.map((c) => c.name).sort()).toEqual(['Desk', 'Drawer'])
    }
  })

  it('treats a different fingerprint as a different card', () => {
    const card = record('0123456789abcdef', 'Old', snap({ fingerprint: 'other' }))
    expect(identify([card], snap()).kind).toBe('new')
  })

  it('counts two empty card contents as the same content', () => {
    expect(overlap(snap({ games: [], consoles: [] }), snap({ games: [], consoles: [] }))).toEqual({ consoles: 1, games: 1 })
  })
})

describe('records on disk', () => {
  it('writes one file per card, with no temporary file left behind, and reads it back', async () => {
    const dir = join(root, 'records-b')
    const card = record('0123456789abcdef', 'Drawer', snap())
    await saveCard(dir, card)
    expect((await readdir(dir)).sort()).toEqual(['0123456789abcdef.json'])
    const loaded = await loadCards(dir)
    expect(loaded.cards).toEqual([card])
    expect(loaded.setAside).toEqual([])
  })

  it('sets a damaged record aside in damaged/, says so, and keeps the bytes', async () => {
    const dir = join(root, 'records-c')
    await mkdir(dir, { recursive: true })
    await writeFile(`${dir}/fedcba9876543210.json`, '{"format": 1, "id": ')
    await saveCard(dir, record('0123456789abcdef', 'Good', snap()))
    const loaded = await loadCards(dir)
    expect(loaded.cards.map((c) => c.name)).toEqual(['Good'])
    expect(loaded.setAside).toEqual(['fedcba9876543210.json'])
    expect(await readFile(`${dir}/damaged/fedcba9876543210.json`, 'utf8')).toBe('{"format": 1, "id": ')
  })

  it('leaves a record that cannot be read right now where it is', async () => {
    const dir = join(root, 'records-unreadable')
    // A folder in the record's place: reading it fails, on every system, whoever runs the test.
    await mkdir(`${dir}/fedcba9876543210.json`, { recursive: true })
    const loaded = await loadCards(dir)
    expect(loaded.unreadable).toEqual(['fedcba9876543210.json'])
    expect(loaded.setAside).toEqual([])
    expect(await readdir(dir)).toEqual(['fedcba9876543210.json'])
  })

  it('knows from sizes alone that a card was never remembered, so it need not be read', () => {
    const mine = record('0123456789abcdef', 'A', snap({ fingerprint: fingerprintOf(drive) }))
    expect(mayBeRemembered([mine], drive)).toBe(true)
    expect(mayBeRemembered([record('0123456789abcdef', 'A', snap())], drive)).toBe(false)
    expect(mayBeRemembered([], drive)).toBe(false)
    expect(mayBeRemembered([mine], { ...drive, size: null })).toBe(false)
  })

  it('forgets only the one file it is given', async () => {
    const dir = join(root, 'records-d')
    await saveCard(dir, record('0123456789abcdef', 'A', snap()))
    await saveCard(dir, record('fedcba9876543210', 'B', snap()))
    await forgetCard(dir, '0123456789abcdef')
    expect((await readdir(dir)).sort()).toEqual(['fedcba9876543210.json'])
  })

  it('moves a merged-away record to merged/ instead of deleting it', async () => {
    const dir = join(root, 'records-e')
    await saveCard(dir, record('0123456789abcdef', 'A', snap()))
    await setMergedAside(dir, '0123456789abcdef')
    expect(await readdir(dir)).toEqual(['merged'])
    expect(await readdir(`${dir}/merged`)).toEqual(['0123456789abcdef.json'])
  })

  it('refuses a record id that is not ours, so no other path can be named', async () => {
    await expect(forgetCard(join(root, 'records-d'), '../../etc/passwd')).rejects.toThrow('bad id')
    await expect(saveCard(join(root, 'records-d'), { ...record('0123456789abcdef', 'A', snap()), id: '../x' })).rejects.toThrow('bad id')
  })
})

describe('the same save on two cards', () => {
  const save = (sha256: string) => ({ console: 'gba', save: 'Game-1', sha256, bytes: 5, modifiedMs: Date.parse('2026-11-02T10:00:00Z') })

  it('points out a save that differs between two cards, with both dates, and changes nothing', () => {
    const a = record('0123456789abcdef', 'Drawer', { ...snap(), saves: [save('aaa')] })
    const b = record('fedcba9876543210', 'Desk', { ...snap(), saves: [save('bbb')] })
    const clashes = saveClashes([a, b])
    expect(clashes).toHaveLength(1)
    expect(clashes[0]!.a.cardName).toBe('Drawer')
    expect(clashes[0]!.b.cardName).toBe('Desk')
    expect(clashes[0]!.a.modifiedMs).toBe(Date.parse('2026-11-02T10:00:00Z'))
    expect(a.snapshot.saves[0]!.sha256).toBe('aaa')
    expect(b.snapshot.saves[0]!.sha256).toBe('bbb')
  })

  it('says nothing when the save is the same on both cards', () => {
    const a = record('0123456789abcdef', 'Drawer', { ...snap(), saves: [save('same')] })
    const b = record('fedcba9876543210', 'Desk', { ...snap(), saves: [save('same')] })
    expect(saveClashes([a, b])).toEqual([])
  })
})

describe('search across all cards', () => {
  it('finds a game on any card, case-blind, and says which card it is on', () => {
    const a = record('0123456789abcdef', 'Drawer', snap({ games: ['gba/Metroid Fusion.gba'] }))
    const b = record('fedcba9876543210', 'Desk', snap({ games: ['snes/Super Metroid.sfc'] }))
    const { hits, total } = searchGames([a, b], 'metroid')
    expect(total).toBe(2)
    expect(hits.map((h) => h.cardName).sort()).toEqual(['Desk', 'Drawer'])
  })

  it('searches 10,000 games on 5 cards well under a second', () => {
    const cards: RememberedCard[] = []
    for (let c = 0; c < 5; c++) {
      const games = Array.from({ length: 2000 }, (_, g) => `gba/Game ${c}-${g}.gba`)
      cards.push(record(`00000000000000${c}${c}`, `Card ${c}`, snap({ games })))
    }
    const started = performance.now()
    const { total } = searchGames(cards, 'game 3-1')
    const took = performance.now() - started
    expect(total).toBe(1111)
    expect(took).toBeLessThan(1000)
  })

  it('finds nothing for an empty search', () => {
    expect(searchGames([record('0123456789abcdef', 'A', snap())], '  ')).toEqual({ hits: [], total: 0 })
  })
})

describe('names', () => {
  it('trims and keeps a normal name, and refuses empty, long or control-character names', () => {
    expect(cleanName('  Drawer   card ')).toBe('Drawer card')
    expect(cleanName('')).toBeNull()
    expect(cleanName('x'.repeat(61))).toBeNull()
    expect(cleanName('bad\u0007name')).toBeNull()
    expect(cleanName(42)).toBeNull()
  })
})
