import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  addResult,
  fileNameFor,
  keyFor,
  loadCard,
  nodeHealthStore,
  parseCardFile,
  type HealthKind,
  type NewLine
} from '../src/core/card-health'
import { secondsSince, timeWords } from '../src/core/job-time'
import type { Drive } from '../src/core/types'

// Every job writes its history line through addResult (recordJob in main/tools/card-health.ts). These tests use the
// same core function on a real folder, so what a job keeps is what the screen later shows.
const GB = 1024 ** 3
const card = (name = 'EASYROMS'): Drive => ({
  id: `/dev/${name}`,
  name,
  size: 16 * GB,
  bus: 'USB reader',
  removable: true,
  system: false,
  partitions: [
    { index: 0, size: 64 * 1024 * 1024, label: 'boot' },
    { index: 1, size: 16 * GB - 64 * 1024 * 1024, label: 'EASYROMS' }
  ] as unknown as Drive['partitions']
})
const KEY = keyFor(card()) as string
const TODAY = '2026-12-28'

let tmp = ''
afterEach(async () => {
  if (tmp) await rm(tmp, { recursive: true, force: true })
  tmp = ''
})

function line(kind: HealthKind, over: Partial<NewLine> = {}): NewLine {
  return { date: TODAY, kind, error: false, summary: `${kind} done.`, reader: 'USB reader', writeMBps: null, readMBps: null, seconds: 12, ...over }
}

describe('every kind of job lands in the card history', () => {
  for (const kind of ['speed', 'check', 'capacity', 'fill', 'format'] as const) {
    it(`keeps a ${kind} result with its date, time taken and words`, async () => {
      tmp = await mkdtemp(join(tmpdir(), 'card-jobs-'))
      const store = nodeHealthStore(tmp)
      const outcome = await addResult(store, card(), line(kind, { error: kind === 'check' }), TODAY)
      expect(outcome.status).toBe('saved')
      const loaded = await loadCard(store, KEY, TODAY)
      expect(loaded.status === 'ok' && loaded.files[0]?.lines[0]).toMatchObject({ kind, date: TODAY, seconds: 12, summary: `${kind} done.` })
    })
  }

  it('keeps a time taken of null when the job was not timed, and reads older lines with no time', () => {
    const file = parseCardFile(
      JSON.stringify({ version: 1, key: KEY, slot: 1, names: ['EASYROMS'], label: null, lines: [{ seq: 1, date: TODAY, kind: 'fill', error: false, summary: 'Filled.', reader: null, writeMBps: null, readMBps: null, clockBack: false }] })
    )
    expect(file.ok).toBe(true)
    const bad = parseCardFile(
      JSON.stringify({ version: 1, key: KEY, slot: 1, names: [], label: null, lines: [{ seq: 1, date: TODAY, kind: 'fill', error: false, summary: 'x', reader: null, writeMBps: null, readMBps: null, clockBack: false, seconds: 'soon' }] })
    )
    expect(bad.ok).toBe(false)
  })

  it('refuses a line with a kind it does not know, so the file is set aside instead of guessed at', () => {
    const text = JSON.stringify({ version: 1, key: KEY, slot: 1, names: [], label: null, lines: [{ seq: 1, date: TODAY, kind: 'bogus', error: false, summary: 'x', reader: null, writeMBps: null, readMBps: null, clockBack: false }] })
    expect(parseCardFile(text).ok).toBe(false)
  })
})

describe('a damaged history never blocks a job', () => {
  it('sets a damaged file aside and still keeps the new result', async () => {
    tmp = await mkdtemp(join(tmpdir(), 'card-jobs-'))
    await writeFile(join(tmp, fileNameFor(KEY, 1)), '{not json')
    const outcome = await addResult(nodeHealthStore(tmp), card(), line('fill'), TODAY)
    expect(outcome.status).toBe('saved')
    const names = (await readdir(tmp)).sort()
    expect(names.some((n) => n.includes('.damaged-'))).toBe(true)
    expect(names).toContain(fileNameFor(KEY, 1))
  })
})

describe('time taken', () => {
  it('counts whole seconds from a start time, and is unknown without one', () => {
    expect(secondsSince(null)).toBeNull()
    const now = Date.now()
    expect(secondsSince(now - 4300)).toBe(4)
    expect(secondsSince(now + 60_000)).toBe(0)
  })
})

describe('time taken in plain words', () => {
  it('says seconds, then minutes and seconds, and says when a job was not timed', () => {
    expect(timeWords(null)).toBe('Not timed')
    expect(timeWords(0)).toBe('0 s')
    expect(timeWords(45)).toBe('45 s')
    expect(timeWords(200)).toBe('3 min 20 s')
  })
})
