import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { applySnapshot, identify, loadCards, newRecord, saveCard, takeSnapshot, type Snapshot } from '../src/core/my-cards'
import { makeSampleCard } from '../src/core/sample'
import { cardKeyOf, fingerprintOf } from '../src/core/save-vault'
import type { Drive } from '../src/core/types'

/*
 * Two identical cards (same game, same sizes, same contents) must keep their own names and history. A name given to
 * one of them never shows on the other. Records made by an earlier version (no card key) are asked about, once.
 */

let root = ''
let drive: Drive

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'card-names-two-'))
  drive = await makeSampleCard(join(root, 'card'))
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

/** The same card with a volume id on each partition (a strong mark). */
const marked = (volumeId: string, base: Drive = drive): Drive => ({
  ...base,
  partitions: base.partitions.map((p, i) => ({ ...p, volumeId: `${volumeId}-${i}` }))
})

/** A snapshot built by hand, the way takeSnapshot builds it. `key` is the card key; omit it for an earlier version's record. */
function snap(key: string | null | undefined, games: string[] = ['gba/a.gba', 'gba/b.gba']): Snapshot {
  return {
    fingerprint: 'fp-two',
    ...(key === undefined ? {} : { cardKey: key }),
    sizeBytes: 64e9,
    kind: 'both',
    consoles: [{ folder: 'gba', name: 'GBA', games: games.length, bytes: 10 }],
    games: games.map((file) => ({ console: 'gba', file, bytes: 10 })),
    saves: [],
    complete: true,
    problems: []
  }
}

const at = new Date('2026-12-01T10:00:00Z')

describe('two identical cards', () => {
  it('a record with one card key is never shown for the other card', () => {
    const drawer = newRecord(snap('KEY-A'), 'Drawer', null, at, 'aaaaaaaaaaaaaaaa')
    expect(identify([drawer], snap('KEY-A'))).toEqual({ kind: 'same', card: drawer })
    expect(identify([drawer], snap('KEY-B')).kind).toBe('new')
  })

  it('each card keeps its own name when both are remembered', () => {
    const drawer = newRecord(snap('KEY-A'), 'Drawer', null, at, 'aaaaaaaaaaaaaaaa')
    const desk = newRecord(snap('KEY-B'), 'Desk', null, at, 'bbbbbbbbbbbbbbbb')
    const cards = [drawer, desk]
    expect(identify(cards, snap('KEY-A'))).toEqual({ kind: 'same', card: drawer })
    expect(identify(cards, snap('KEY-B'))).toEqual({ kind: 'same', card: desk })
  })

  it('a card key is taken from the card when it is read, and is kept with the record on disk', async () => {
    const strong = marked('AAAA-1111')
    expect(cardKeyOf(strong)).not.toBe(fingerprintOf(strong))
    const read = await takeSnapshot(strong)
    expect(read.cardKey).toBe(cardKeyOf(strong))
    const dir = join(root, 'records-one')
    const card = newRecord(read, 'Drawer', null, at, 'cccccccccccccccc')
    await saveCard(dir, card)
    const loaded = await loadCards(dir)
    expect(loaded.cards[0]!.snapshot.cardKey).toBe(read.cardKey)
    expect(loaded.setAside).toEqual([])
  })

  it('a card without volume ids keeps the old rule: its sizes and its contents', async () => {
    const weak = await takeSnapshot(drive)
    expect(weak.cardKey).toBe(fingerprintOf(drive))
    const sameSize: Snapshot = { ...snap(undefined, ['gba/a.gba', 'gba/b.gba', 'gba/c.gba']), fingerprint: fingerprintOf(drive), cardKey: fingerprintOf(drive) }
    const card = newRecord(sameSize, 'Weak', null, at, 'dddddddddddddddd')
    expect(identify([card], sameSize)).toEqual({ kind: 'same', card })
  })
})

describe('a record from an earlier version (no card key)', () => {
  it('is asked about once, the same way Saves asks; the answer keeps the key', () => {
    const old = newRecord(snap(undefined), 'Old name', null, at, 'eeeeeeeeeeeeeeee')
    const first = identify([old], snap('KEY-A'))
    expect(first).toMatchObject({ kind: 'ask', reason: 'older-record' })
    if (first.kind !== 'ask') return
    expect(first.candidates).toEqual([old])
    // The person says "same": the record takes this card's key.
    const claimed = applySnapshot(old, snap('KEY-A'), at)
    expect(claimed.snapshot.cardKey).toBe('KEY-A')
    expect(identify([claimed], snap('KEY-A'))).toEqual({ kind: 'same', card: claimed })
    // The other identical card no longer sees the old name.
    expect(identify([claimed], snap('KEY-B')).kind).toBe('new')
  })

  it('with different contents it is asked as content-differs, never matched on its own', () => {
    const old = newRecord(snap(undefined, ['gba/x.gba', 'gba/y.gba', 'gba/z.gba']), 'Old', null, at, 'ffffffffffffffff')
    const result = identify([old], snap('KEY-A'))
    expect(result).toMatchObject({ kind: 'ask', reason: 'content-differs' })
  })

  it('a damaged card key on a record sets that record aside, and nothing is shown for it', async () => {
    const dir = join(root, 'records-damaged')
    await saveCard(dir, newRecord(snap('KEY-A'), 'Fine', null, at, '1111111111111111'))
    const names = await readdir(dir)
    const file = names.find((n) => n.endsWith('.json'))!
    const body = JSON.parse(await readFile(join(dir, file), 'utf8')) as Record<string, unknown>
    await writeFile(join(dir, file), JSON.stringify({ ...body, snapshot: { ...snap('KEY-A'), cardKey: 42 } }))
    const loaded = await loadCards(dir)
    expect(loaded.cards).toEqual([])
    expect(loaded.setAside.length + loaded.unreadable.length).toBeGreaterThan(0)
  })
})

