import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  addResult,
  carryCandidates,
  carryHistory,
  carryNameFor,
  dropCarry,
  fileNameFor,
  keyFor,
  loadCard,
  markFormatted,
  nodeHealthStore,
  parseCarry,
  type NewLine
} from '../src/core/card-health'
import type { Drive } from '../src/core/types'

// A card before and after a format: the card's size is the same, but the partitions moved, so the fingerprint changes.
const GB = 1024 ** 3
const MB = 1024 * 1024
const before = (name = 'EASYROMS'): Drive => ({
  id: '/dev/disk4',
  name,
  size: 16 * GB,
  bus: 'USB reader',
  removable: true,
  system: false,
  partitions: [{ index: 0, size: 64 * MB, label: 'boot' }, { index: 1, size: 16 * GB - 64 * MB, label: 'EASYROMS' }] as unknown as Drive['partitions']
})
const after = (): Drive => ({
  ...before(),
  partitions: [{ index: 0, size: 128 * MB, label: 'boot' }, { index: 1, size: 16 * GB - 128 * MB, label: 'EASYROMS' }] as unknown as Drive['partitions']
})
const OTHER_SIZE = (): Drive => ({ ...before(), size: 32 * GB })

const TODAY = '2026-12-28'
let tmp = ''
afterEach(async () => {
  if (tmp) await rm(tmp, { recursive: true, force: true })
  tmp = ''
})

function speed(date: string, write: number): NewLine {
  return { date, kind: 'speed', error: false, summary: `Speed test: writing ${write} MB per second.`, reader: 'USB reader', writeMBps: write, readMBps: null, seconds: 20 }
}

async function withHistory(): Promise<{ store: ReturnType<typeof nodeHealthStore>; oldKey: string }> {
  tmp = await mkdtemp(join(tmpdir(), 'card-carry-'))
  const store = nodeHealthStore(tmp)
  await addResult(store, before(), speed('2026-12-01', 30), TODAY)
  await addResult(store, before(), speed('2026-12-10', 31), TODAY)
  const oldKey = keyFor(before()) as string
  return { store, oldKey }
}

describe('a format leaves a note, and only a card of the same size is asked about', () => {
  it('marks a finished format of a card that has a history', async () => {
    const { store, oldKey } = await withHistory()
    expect(await markFormatted(store, before(), TODAY)).toBe(true)
    const text = await store.read(carryNameFor(oldKey))
    expect(parseCarry(text)).toEqual({ version: 1, oldKey, sizeBytes: 16 * GB, date: TODAY })
  })

  it('leaves no note for a card that has no history yet', async () => {
    tmp = await mkdtemp(join(tmpdir(), 'card-carry-'))
    expect(await markFormatted(nodeHealthStore(tmp), before(), TODAY)).toBe(false)
    expect(await readdir(tmp)).toEqual([])
  })

  it('asks about a card of the same size with a new fingerprint, and not about another size', async () => {
    const { store } = await withHistory()
    await markFormatted(store, before(), TODAY)
    expect((await carryCandidates(store, after())).map((c) => c.oldKey)).toEqual([keyFor(before())])
    expect(await carryCandidates(store, OTHER_SIZE())).toEqual([])
  })

  it('drops a note for the same fingerprint, because that card did not change', async () => {
    const { store, oldKey } = await withHistory()
    await markFormatted(store, before(), TODAY)
    expect(await carryCandidates(store, before())).toEqual([])
    expect((await readdir(tmp)).includes(carryNameFor(oldKey))).toBe(false)
  })

  it('treats a note that cannot be read as no note, and leaves it where it is', async () => {
    const { store, oldKey } = await withHistory()
    await writeFile(join(tmp, carryNameFor(oldKey)), '{broken')
    expect(await carryCandidates(store, after())).toEqual([])
    expect((await readdir(tmp)).includes(carryNameFor(oldKey))).toBe(true)
  })
})

describe('yes moves the history, no leaves it', () => {
  it('a yes moves every file of the history under the new fingerprint, and nothing is lost', async () => {
    const { store, oldKey } = await withHistory()
    await markFormatted(store, before(), TODAY)
    const newKey = keyFor(after()) as string
    const outcome = await carryHistory(store, after(), oldKey, TODAY)
    expect(outcome.status).toBe('saved')
    const moved = await loadCard(store, newKey, TODAY)
    expect(moved.status === 'ok' && moved.files[0]?.lines.map((l) => l.summary)).toEqual([
      'Speed test: writing 30 MB per second.',
      'Speed test: writing 31 MB per second.'
    ])
    expect((await loadCard(store, oldKey, TODAY)).status).toBe('none')
    const names = (await readdir(tmp)).sort()
    expect(names).toEqual([fileNameFor(newKey, 1)])
    expect(await carryCandidates(store, after())).toEqual([])
  })

  it('a no leaves the old history where it was and asks no more', async () => {
    const { store, oldKey } = await withHistory()
    await markFormatted(store, before(), TODAY)
    await dropCarry(store, oldKey)
    expect((await loadCard(store, oldKey, TODAY)).status).toBe('ok')
    expect(await carryCandidates(store, after())).toEqual([])
  })

  it('refuses to move onto a card that already has a history, and changes nothing', async () => {
    const { store, oldKey } = await withHistory()
    await addResult(store, after(), speed('2026-12-20', 12), TODAY)
    const before2 = (await readdir(tmp)).sort()
    const outcome = await carryHistory(store, after(), oldKey, TODAY)
    expect(outcome.status).toBe('failed')
    expect((await readdir(tmp)).sort()).toEqual(before2)
  })

  it('keeps the old history whole when a write to the new card fails', async () => {
    const { store, oldKey } = await withHistory()
    await markFormatted(store, before(), TODAY)
    const failing = { ...store, write: async (name: string, text: string) => { if (name.startsWith(keyFor(after()) as string)) throw new Error('disk full'); return store.write(name, text) } }
    const outcome = await carryHistory(failing, after(), oldKey, TODAY)
    expect(outcome.status).toBe('failed')
    expect((await loadCard(store, oldKey, TODAY)).status).toBe('ok')
    expect((await readdir(tmp)).some((n) => n.startsWith(keyFor(after()) as string))).toBe(false)
  })
})
