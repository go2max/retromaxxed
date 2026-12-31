import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  setAsideNote,
  HELD_CAP,
  HealthWriteError,
  LINE_CAP,
  pendingNameFor,
  splitLatest,
  KEEP_DETAILED,
  addResult,
  answerPending,
  appendLine,
  applyAnswer,
  capacityOutcome,
  deleteCard,
  fileNameFor,
  identify,
  keyFor,
  loadCard,
  newCardFile,
  nodeHealthStore,
  parseCardFile,
  renameCard,
  serializeCardFile,
  warningsFor,
  type CardFile,
  type HealthStore,
  type NewLine
} from '../src/core/card-health'
import type { Drive } from '../src/core/types'

// A card of one model: same sizes, so the same fingerprint. Names are what the reader reports.
function cardOf(name: string, bus: string | null = 'USB reader'): Drive {
  const GB = 1024 ** 3
  return {
    id: `/dev/${name}`,
    name,
    size: 16 * GB,
    bus,
    removable: true,
    system: false,
    partitions: [
      { index: 0, size: 64 * 1024 * 1024, label: 'boot' },
      { index: 1, size: 16 * GB - 64 * 1024 * 1024, label: 'EASYROMS' }
    ] as unknown as Drive['partitions']
  }
}

const KEY = keyFor(cardOf('EASYROMS')) as string

function speed(date: string, write: number, read = 80): NewLine {
  return {
    date,
    kind: 'speed',
    error: false,
    summary: `Speed test: writing ${write} MB per second, reading ${read} MB per second.`,
    reader: 'USB reader',
    writeMBps: write,
    readMBps: read
  }
}

function readError(date: string): NewLine {
  return { date, kind: 'check', error: true, summary: 'File system check: errors found.', reader: 'USB reader', writeMBps: null, readMBps: null }
}

/** An in-memory store. Each name holds text; `failWrites` makes every write fail the way a full disk does. */
function memoryStore(files: Record<string, string> = {}, options: { failWrites?: 'full' | 'failed'; unreadable?: string[] } = {}) {
  const data = { ...files }
  const store: HealthStore = {
    async list() {
      return Object.keys(data)
    },
    async read(name) {
      if (options.unreadable?.includes(name)) throw Object.assign(new Error('denied'), { code: 'EACCES' })
      const text = data[name]
      if (text === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      return text
    },
    async write(name, text) {
      if (options.failWrites) {
        throw new HealthWriteError(options.failWrites, options.failWrites === 'full' ? 'The computer ran out of room.' : 'failed')
      }
      data[name] = text
    },
    async rename(from, to) {
      data[to] = data[from] as string
      delete data[from]
    },
    async remove(name) {
      delete data[name]
    }
  }
  return { store, data }
}

function fileText(key: string, slot: number, lines: CardFile['lines'], names = ['EASYROMS']): string {
  return serializeCardFile({ version: 1, key, slot, names, label: null, lines })
}

const TODAY = '2026-12-28'
let tmp: string | null = null
afterEach(async () => {
  if (tmp) await rm(tmp, { recursive: true, force: true })
  tmp = null
})

describe('which card is this', () => {
  it('gives the same fingerprint for two cards of one model and layout', () => {
    expect(keyFor(cardOf('EASYROMS'))).toBe(keyFor(cardOf('Card (2)')))
  })

  it('has no key when the computer did not report every size', () => {
    const drive = { ...cardOf('EASYROMS'), size: null }
    expect(keyFor(drive)).toBeNull()
  })

  it('asks when a known fingerprint shows up under a name it has not seen', async () => {
    const { store } = memoryStore({ [fileNameFor(KEY, 1)]: fileText(KEY, 1, []) })
    const loaded = await loadCard(store, KEY, TODAY)
    expect(loaded.status).toBe('ok')
    expect(identify('Card (2)', loaded.files).status).toBe('ask')
  })

  it('never merges two cards silently: the second card gets its own file after a "new" answer', async () => {
    const { store, data } = memoryStore({ [fileNameFor(KEY, 1)]: fileText(KEY, 1, [{ ...speed(TODAY, 30), seq: 0, clockBack: false }]) })
    const outcome = await addResult(store, cardOf('Card (2)'), speed(TODAY, 31))
    expect(outcome.status).toBe('asked')
    // Nothing is written to the first card's file until the person answers.
    expect(JSON.parse(data[fileNameFor(KEY, 1)] as string).lines).toHaveLength(1)

    const answered = await answerPending(store, cardOf('Card (2)'), 'new', TODAY)
    expect(answered.status).toBe('saved')
    expect(answered.slot).toBe(2)
    expect(Object.keys(data).filter((n) => n.startsWith(KEY)).sort()).toEqual([fileNameFor(KEY, 1), fileNameFor(KEY, 2)].sort())
  })

  it('adds the name to the card when the person says it is the same card, so it asks only once', async () => {
    const { store } = memoryStore({ [fileNameFor(KEY, 1)]: fileText(KEY, 1, [{ ...speed(TODAY, 30), seq: 0, clockBack: false }]) })
    await addResult(store, cardOf('Card (2)'), speed(TODAY, 31))
    const answered = await answerPending(store, cardOf('Card (2)'), { slot: 1 }, TODAY)
    expect(answered.status).toBe('saved')
    const again = await addResult(store, cardOf('Card (2)'), speed(TODAY, 32))
    expect(again.status).toBe('saved')
  })

  it('asks when a new write speed does not fit the card it matched', async () => {
    const lines = [30, 31, 29, 30].map((w, i) => ({ ...speed(TODAY, w), seq: i, clockBack: false }))
    const { store, data } = memoryStore({ [fileNameFor(KEY, 1)]: fileText(KEY, 1, lines) })
    const outcome = await addResult(store, cardOf('EASYROMS'), speed(TODAY, 400))
    expect(outcome.status).toBe('asked')
    expect(JSON.parse(data[fileNameFor(KEY, 1)] as string).lines).toHaveLength(4)
  })
})

describe('one history after reinsert', () => {
  it('puts two benchmarks of the same test card in one history', async () => {
    const { store, data } = memoryStore()
    expect((await addResult(store, cardOf('EASYROMS'), speed('2026-12-01', 30))).status).toBe('saved')
    // Reinsert: the same card, read by a different reader, under the same name.
    expect((await addResult(store, cardOf('EASYROMS', 'USB 3 reader'), speed('2026-12-20', 31))).status).toBe('saved')
    const file = parseCardFile(data[fileNameFor(KEY, 1)] as string)
    expect(file.ok && file.file.lines.map((l) => l.date)).toEqual(['2026-12-01', '2026-12-20'])
    expect(Object.keys(data)).toHaveLength(1)
  })
})

describe('warnings', () => {
  it('warns at once on a read or verify error, with the date', () => {
    const file: CardFile = { ...newCardFile(KEY, 1, 'EASYROMS'), lines: [{ ...readError('2026-12-27'), seq: 0, clockBack: false }] }
    const [warning] = warningsFor(file)
    expect(warning?.kind).toBe('error')
    expect(warning?.text).toContain('2026-12-27')
    expect(warning?.text).toContain('Copy your saves off')
  })

  it('does not warn for one slow result', () => {
    const values = [30, 31, 29, 30, 31, 10]
    const file: CardFile = { ...newCardFile(KEY, 1, 'EASYROMS'), lines: values.map((w, i) => ({ ...speed(TODAY, w), seq: i, clockBack: false })) }
    expect(warningsFor(file).filter((w) => w.kind === 'slow')).toEqual([])
  })

  it('warns when three results in a row are more than a third below the middle value', () => {
    const values = [30, 31, 29, 30, 19, 18, 17]
    const file: CardFile = { ...newCardFile(KEY, 1, 'EASYROMS'), lines: values.map((w, i) => ({ ...speed(TODAY, w), seq: i, clockBack: false })) }
    expect(warningsFor(file).some((w) => w.kind === 'slow')).toBe(true)
  })

  it('does not warn when only two of the last three are slow', () => {
    const values = [30, 31, 29, 30, 31, 19, 30]
    const file: CardFile = { ...newCardFile(KEY, 1, 'EASYROMS'), lines: values.map((w, i) => ({ ...speed(TODAY, w), seq: i, clockBack: false })) }
    expect(warningsFor(file).some((w) => w.kind === 'slow')).toBe(false)
  })

  it('does not decide on slowdown with too few results', () => {
    const values = [30, 10, 10, 10]
    const file: CardFile = { ...newCardFile(KEY, 1, 'EASYROMS'), lines: values.map((w, i) => ({ ...speed(TODAY, w), seq: i, clockBack: false })) }
    expect(warningsFor(file).some((w) => w.kind === 'slow')).toBe(false)
  })
})

describe('damaged and unreadable files', () => {
  it('sets a damaged file aside under a dated name and says so; the app goes on', async () => {
    const { store, data } = memoryStore({ [fileNameFor(KEY, 1)]: '{ not json' })
    const loaded = await loadCard(store, KEY, TODAY)
    expect(loaded.status).toBe('none')
    expect(loaded.setAside).toEqual([`${fileNameFor(KEY, 1)}.damaged-${TODAY}`])
    expect(data[fileNameFor(KEY, 1)]).toBeUndefined()
    expect(data[`${fileNameFor(KEY, 1)}.damaged-${TODAY}`]).toBe('{ not json')
  })

  it('keeps a second set-aside file from overwriting the first', async () => {
    const name = fileNameFor(KEY, 1)
    const { store } = memoryStore({ [name]: 'bad', [`${name}.damaged-${TODAY}`]: 'older bad' })
    const loaded = await loadCard(store, KEY, TODAY)
    expect(loaded.setAside).toEqual([`${name}.damaged-${TODAY}-2`])
  })

  it('reports a file it cannot read as unreadable, never as empty', async () => {
    const { store } = memoryStore({ [fileNameFor(KEY, 1)]: fileText(KEY, 1, []) }, { unreadable: [fileNameFor(KEY, 1)] })
    const loaded = await loadCard(store, KEY, TODAY)
    expect(loaded.status).toBe('unreadable')
    expect(loaded.status === 'unreadable' && loaded.problem).toContain("couldn't be read")
  })

  it('refuses to add a result to a card whose file it cannot read, and changes nothing', async () => {
    const name = fileNameFor(KEY, 1)
    const { store, data } = memoryStore({ [name]: fileText(KEY, 1, []) }, { unreadable: [name] })
    const outcome = await addResult(store, cardOf('EASYROMS'), speed(TODAY, 30))
    expect(outcome.status).toBe('failed')
    expect(data[name]).toBe(fileText(KEY, 1, []))
  })
})

describe('full disk and failed writes', () => {
  it('says the computer is full, keeps the old history, and never throws', async () => {
    const name = fileNameFor(KEY, 1)
    const before = fileText(KEY, 1, [{ ...speed(TODAY, 30), seq: 0, clockBack: false }])
    const { store, data } = memoryStore({ [name]: before }, { failWrites: 'full' })
    const outcome = await addResult(store, cardOf('EASYROMS'), speed(TODAY, 31))
    expect(outcome.status).toBe('failed')
    expect(outcome.message).toContain('ran out of room')
    expect(data[name]).toBe(before)
  })

  it('leaves no temporary file behind when the real disk write fails', async () => {
    tmp = await mkdtemp(join(tmpdir(), 'card-health-'))
    const store = nodeHealthStore(tmp)
    await store.write(fileNameFor(KEY, 1), 'kept')
    // A name the store can't rename onto: a folder where the file should go.
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(tmp, 'blocked'))
    await expect(store.write('blocked', 'x')).rejects.toBeInstanceOf(HealthWriteError)
    const names = await readdir(tmp)
    expect(names.filter((n) => n.endsWith('.tmp'))).toEqual([])
    expect(await readFile(join(tmp, fileNameFor(KEY, 1)), 'utf8')).toBe('kept')
  })
})

describe('size: 10,000 results', () => {
  it('keeps the file at or under the 500-line cap and loses no result', () => {
    let file = newCardFile(KEY, 1, 'EASYROMS')
    for (let i = 0; i < 10_000; i++) {
      const day = new Date(Date.UTC(2020, 0, 1) + i * 86_400_000).toISOString().slice(0, 10)
      file = appendLine(file, speed(day, 30 + (i % 3)))
    }
    expect(file.lines.length).toBeLessThanOrEqual(LINE_CAP)
    const detailed = file.lines.filter((l) => l.kind !== 'month')
    expect(detailed.length).toBe(KEEP_DETAILED)
    const folded = file.lines.filter((l) => l.kind === 'month').reduce((sum, l) => sum + (l.count ?? 0), 0)
    expect(folded + detailed.length).toBe(10_000)
    // Oldest first, and the newest result is still there.
    expect(file.lines.map((l) => l.seq)).toEqual([...file.lines.map((l) => l.seq)].sort((a, b) => a - b))
    expect(detailed.at(-1)?.date).toBe(new Date(Date.UTC(2020, 0, 1) + 9_999 * 86_400_000).toISOString().slice(0, 10))
  })

  it('round-trips a full file through the text format', () => {
    let file = newCardFile(KEY, 1, 'EASYROMS')
    for (let i = 0; i < 600; i++) file = appendLine(file, speed(TODAY, 30))
    const parsed = parseCardFile(serializeCardFile(file))
    expect(parsed.ok && parsed.file.lines.length).toBe(file.lines.length)
  })
})

describe('clocks that go backwards', () => {
  it('keeps the order the results were recorded in and marks the line', () => {
    let file = newCardFile(KEY, 1, 'EASYROMS')
    file = appendLine(file, speed('2026-12-20', 30))
    file = appendLine(file, speed('2026-12-02', 31))
    file = appendLine(file, speed('2026-12-25', 32))
    expect(file.lines.map((l) => l.seq)).toEqual([0, 1, 2])
    expect(file.lines.map((l) => l.clockBack)).toEqual([false, true, false])
  })
})

describe('renaming and deleting', () => {
  it('renames one card and refuses a missing one', async () => {
    const { store, data } = memoryStore({ [fileNameFor(KEY, 1)]: fileText(KEY, 1, []) })
    expect(await renameCard(store, KEY, 1, '  Games card  ', TODAY)).toBe('done')
    expect(JSON.parse(data[fileNameFor(KEY, 1)] as string).label).toBe('Games card')
    expect(await renameCard(store, KEY, 9, 'x', TODAY)).toBe('missing')
  })

  it('deletes only that card file and leaves the other card alone', async () => {
    const { store, data } = memoryStore({
      [fileNameFor(KEY, 1)]: fileText(KEY, 1, []),
      [fileNameFor(KEY, 2)]: fileText(KEY, 2, [], ['Other'])
    })
    expect(await deleteCard(store, KEY, 1)).toBe(true)
    expect(Object.keys(data)).toEqual([fileNameFor(KEY, 2)])
    expect(await deleteCard(store, KEY, 1)).toBe(false)
  })
})

describe('the store on a real folder', () => {
  it('writes and reads back through a temporary file, with a name made from the fingerprint', async () => {
    tmp = await mkdtemp(join(tmpdir(), 'card-health-'))
    const outcome = await addResult(nodeHealthStore(tmp), cardOf('EASYROMS'), speed(TODAY, 30))
    expect(outcome.status).toBe('saved')
    expect(await readdir(tmp)).toEqual([fileNameFor(KEY, 1)])
    const loaded = await loadCard(nodeHealthStore(tmp), KEY, TODAY)
    expect(loaded.status === 'ok' && loaded.files[0]?.lines.length).toBe(1)
  })

  it('finds no history when the folder does not exist yet', async () => {
    tmp = await mkdtemp(join(tmpdir(), 'card-health-'))
    const loaded = await loadCard(nodeHealthStore(join(tmp, 'missing')), KEY, TODAY)
    expect(loaded.status).toBe('none')
  })

  it('sees a damaged file on disk, sets it aside, and writes nothing else', async () => {
    tmp = await mkdtemp(join(tmpdir(), 'card-health-'))
    await writeFile(join(tmp, fileNameFor(KEY, 1)), '[1,2')
    const loaded = await loadCard(nodeHealthStore(tmp), KEY, TODAY)
    expect(loaded.setAside).toEqual([`${fileNameFor(KEY, 1)}.damaged-${TODAY}`])
    expect((await readdir(tmp)).sort()).toEqual([`${fileNameFor(KEY, 1)}.damaged-${TODAY}`])
  })
})

describe('answers keep the card file whole', () => {
  it('applyAnswer adds the name to the chosen card only', () => {
    const files = [newCardFile(KEY, 1, 'A'), newCardFile(KEY, 2, 'B')]
    const result = applyAnswer(files, KEY, 'C', { slot: 2 })
    expect(result.slot).toBe(2)
    expect(result.files.find((f) => f.slot === 2)?.names).toEqual(['B', 'C'])
    expect(result.files.find((f) => f.slot === 1)?.names).toEqual(['A'])
  })
})

describe('held results: a list, answered once', () => {
  it('keeps every held result for a name, and one answer saves them all', async () => {
    const { store, data } = memoryStore({ [fileNameFor(KEY, 1)]: fileText(KEY, 1, [{ ...speed(TODAY, 30), seq: 0, clockBack: false }]) })
    await addResult(store, cardOf('Card (2)'), speed(TODAY, 31))
    await addResult(store, cardOf('Card (2)'), speed(TODAY, 32))
    const pending = JSON.parse(data[pendingNameFor(KEY)] as string)
    expect(pending.groups).toHaveLength(1)
    expect(pending.groups[0].lines).toHaveLength(2)
    const answered = await answerPending(store, cardOf('Card (2)'), { slot: 1 }, TODAY)
    expect(answered.status).toBe('saved')
    expect(JSON.parse(data[fileNameFor(KEY, 1)] as string).lines).toHaveLength(3)
    expect(data[pendingNameFor(KEY)]).toBeUndefined()
  })

  it('keeps an error held while a question waits, and loads it for the screen', async () => {
    const { store } = memoryStore({ [fileNameFor(KEY, 1)]: fileText(KEY, 1, []) })
    await addResult(store, cardOf('Card (2)'), readError(TODAY))
    const loaded = await loadCard(store, KEY, TODAY)
    expect(loaded.status === 'ok' && loaded.pending?.groups[0]?.lines.some((l) => l.error)).toBe(true)
  })

  it('never drops an error to make room: the oldest non-error goes first', async () => {
    const { store } = memoryStore({ [fileNameFor(KEY, 1)]: fileText(KEY, 1, []) })
    await addResult(store, cardOf('Card (2)'), readError(TODAY))
    for (let i = 0; i < HELD_CAP + 10; i++) await addResult(store, cardOf('Card (2)'), speed(TODAY, 30 + (i % 2)))
    const loaded = await loadCard(store, KEY, TODAY)
    const lines = loaded.status === 'ok' ? loaded.pending?.groups.flatMap((g) => g.lines) ?? [] : []
    expect(lines.length).toBeLessThanOrEqual(HELD_CAP)
    expect(lines.filter((l) => l.error)).toHaveLength(1)
  })

  it('sets a damaged held file aside, reports it, and does not throw', async () => {
    const name = pendingNameFor(KEY)
    const { store, data } = memoryStore({ [fileNameFor(KEY, 1)]: fileText(KEY, 1, []), [name]: '{"version":1,"key":"x","groups":[{"name":5}]}' })
    const loaded = await loadCard(store, KEY, TODAY)
    expect(loaded.status).toBe('ok')
    expect(loaded.status === 'ok' && loaded.pending).toBeNull()
    expect(loaded.setAside).toEqual([`${name}.damaged-${TODAY}`])
    expect(data[name]).toBeUndefined()
  })
})

describe('one change at a time per card', () => {
  it('lands every write when results and a rename arrive together', async () => {
    const { store, data } = memoryStore({ [fileNameFor(KEY, 1)]: fileText(KEY, 1, []) })
    const jobs: Promise<unknown>[] = []
    for (let i = 0; i < 10; i++) jobs.push(addResult(store, cardOf('EASYROMS'), speed(TODAY, 30)))
    jobs.push(renameCard(store, KEY, 1, 'Games', TODAY))
    await Promise.all(jobs)
    const file = parseCardFile(data[fileNameFor(KEY, 1)] as string)
    expect(file.ok && file.file.lines).toHaveLength(10)
    expect(file.ok && file.file.label).toBe('Games')
  })
})

describe('months with errors keep saying so', () => {
  it('a month summary that folded an error still shows the error', () => {
    let file = newCardFile(KEY, 1, 'EASYROMS')
    file = appendLine(file, readError('2020-01-02'))
    for (let i = 0; i < LINE_CAP + 5; i++) file = appendLine(file, speed('2026-12-01', 30))
    const month = file.lines.find((l) => l.kind === 'month' && l.date.startsWith('2020-01'))
    expect(month?.errors).toBe(1)
    expect(month?.summary).toContain('with errors')
    expect(warningsFor(file).some((w) => w.kind === 'error')).toBe(false)
  })
})

describe('"This is a different card"', () => {
  it('moves the latest result to a new card with the same name, and later results go there', async () => {
    const { store, data } = memoryStore({ [fileNameFor(KEY, 1)]: fileText(KEY, 1, [{ ...speed(TODAY, 30), seq: 0, clockBack: false }]) })
    await addResult(store, cardOf('EASYROMS'), speed('2026-12-02', 31))
    const moved = await splitLatest(store, cardOf('EASYROMS'), 1, TODAY)
    expect(moved.status).toBe('saved')
    expect(moved.slot).toBe(2)
    const old = JSON.parse(data[fileNameFor(KEY, 1)] as string)
    expect(old.lines).toHaveLength(1)
    expect(old.names).toEqual([])
    const next = await addResult(store, cardOf('EASYROMS'), speed(TODAY, 32))
    expect(next.slot).toBe(2)
  })
})

describe('the real-size test: only read and data errors warn', () => {
  it('marks only read-errors and damaged as errors; a size fault, a pass, or a stop is not', () => {
    expect(capacityOutcome('pass').error).toBe(false)
    expect(capacityOutcome('cut-off').error).toBe(false)
    expect(capacityOutcome('wrap').error).toBe(false)
    expect(capacityOutcome('damaged').error).toBe(true)
    expect(capacityOutcome('read-errors').error).toBe(true)
  })
})

describe('a card that holds less than it reports', () => {
  const sizeLine = (kind: 'pass' | 'cut-off' | 'wrap', date: string): NewLine => ({
    date,
    kind: 'capacity',
    ...capacityOutcome(kind),
    reader: null,
    writeMBps: null,
    readMBps: null
  })

  it.each(['cut-off', 'wrap'] as const)('warns at once after %s, and says saves can be lost', (kind) => {
    const file = appendLine(newCardFile('0123456789ab', 1, 'A'), sizeLine(kind, '2026-12-01'))
    expect(warningsFor(file)).toEqual([expect.objectContaining({ kind: 'small', text: expect.stringMatching(/holds less than it reports.*saves included/) })])
  })

  it('goes by the latest real-size test', () => {
    let file = appendLine(newCardFile('0123456789ab', 1, 'A'), sizeLine('wrap', '2026-12-01'))
    file = appendLine(file, sizeLine('pass', '2026-12-02'))
    expect(warningsFor(file)).toEqual([])
  })
})

describe('a set-aside history', () => {
  it('says the history couldn\'t be read, names the file, and never says no results are kept', () => {
    const note = setAsideNote(['c9c7f801bc1f-1.json.damaged-2026-12-30'])
    expect(note).toMatch(/couldn't be read/)
    expect(note).toMatch(/c9c7f801bc1f-1\.json\.damaged-2026-12-30/)
    expect(note).not.toMatch(/No results are kept/)
  })
})

