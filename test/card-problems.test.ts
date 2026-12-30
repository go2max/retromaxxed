import { describe, expect, it } from 'vitest'
import { buildProblemList, type ProblemInputs } from '../src/core/card-problems'
import { checkCardHealth, type HealthEntry, type HealthResult, type HealthSource } from '../src/core/card-scan'
import { DIRTY_SENTENCE } from '../src/core/exfat-check'
import type { SpaceSaverReport } from '../src/core/space-saver'
import type { PartitionCheck } from '../src/core/write-gate'

// Made-up numbers, names and folders only. No card is touched: every result is given in.

const WHEN = '2026-12-29T10:00:00.000Z'

function partition(index: number, over: Partial<PartitionCheck>): PartitionCheck {
  return { index, label: 'EASYROMS', size: 1, verdict: 'fine', headline: 'fine', lines: [], when: WHEN, direct: true, ...over }
}

const emptySpace = (): SpaceSaverReport => ({
  lines: [
    { id: 'duplicates', label: 'Duplicate games', sureness: 'your-choice', where: 'Space Saver', status: 'nothing', bytes: 0, files: 0, problem: null },
    { id: 'mac-leftovers', label: 'Mac leftovers', sureness: 'safe', where: 'Mac leftovers', status: 'nothing', bytes: 0, files: 0, problem: null },
  ],
  totalBytes: 0,
  totalFiles: 0,
  notes: [],
})

function health(over: Partial<HealthResult>): HealthResult {
  return { checked: 10, couldNotRead: [], findings: [], stopped: false, many: false, ...over }
}

const titles = (items: { title: string }[]) => items.map((i) => i.title)

describe('one list of a card\'s problems, worst first', () => {
  it('a made-up card with every fault gives one list, worst first, each with what to do and a link', () => {
    const input: ProblemInputs = {
      partitions: [
        partition(0, { verdict: 'dont-write', headline: 'blocked', lines: [DIRTY_SENTENCE, 'Some space is used by two files at once. Changing one can damage the other.'] }),
        partition(1, { verdict: 'fine' }),
      ],
      health: health({
        checked: 40,
        findings: [
          { path: 'PortMaster/libs/made-up.squashfs', severity: 'damaged', reason: 'cut off', advice: 'copy again', cutOff: true },
          { path: 'made-up.sh', severity: 'damaged', reason: 'not text', advice: 'copy again' },
          { path: 'made-up-look.zip', severity: 'worth-a-look', reason: 'no end', advice: 'check' },
        ],
        couldNotRead: ['made-up-locked'],
      }),
      space: {
        lines: [
          { id: 'duplicates', label: 'Duplicate games', sureness: 'your-choice', where: 'Space Saver', status: 'found', bytes: 5 * 1024 * 1024, files: 3, problem: null },
          { id: 'mac-leftovers', label: 'Mac leftovers', sureness: 'safe', where: 'Mac leftovers', status: 'found', bytes: 4096, files: 2, problem: null },
        ],
        totalBytes: 0,
        totalFiles: 0,
        notes: [],
      },
      clock: { now: Date.now(), computer: 'Europe/Berlin', known: ['Europe/Berlin'], setClock: false, cardZone: null, helperOnCard: true },
    }
    const list = buildProblemList(input)
    const problems = list.items.filter((i) => i.status === 'problem')
    expect(titles(problems)).toEqual(['Card file list', 'Damaged files', 'Shut-down', 'Clock', 'Duplicate games', 'Mac leftovers', 'Files worth a look'])
    // Unknown items come after every problem, never mixed in.
    expect(list.items.slice(problems.length).every((i) => i.status === 'unknown')).toBe(true)
    expect(list.items.slice(problems.length).length).toBeGreaterThan(0)
    // Every problem says what to do; a link goes to a real tool id, or is null for the clock (no tool yet).
    for (const p of problems) expect(p.what.length).toBeGreaterThan(10)
    expect(problems.find((p) => p.id === 'damaged-files')!.count).toBe(2)
    expect(problems.find((p) => p.id === 'damaged-files')!.link?.toolId).toBe('check-up')
    expect(problems.find((p) => p.id === 'duplicates')!.link?.toolId).toBe('space-saver')
    expect(problems.find((p) => p.id === 'mac-leftovers')!.link?.toolId).toBe('mac-leftovers')
    expect(problems.find((p) => p.id === 'wrong-clock')!.link).toBeNull()
    // No file name or path is shown in any sentence.
    expect(JSON.stringify(list)).not.toContain('made-up')
    expect(list.notes.some((n) => /Save settings come from/.test(n))).toBe(true)
  })

  it('a healthy card with 40,000 files gives no false alarm, and the check can be stopped', async () => {
    const entries: HealthEntry[] = Array.from({ length: 40_000 }, (_, i) => ({ name: `made-up-${i}.txt`, kind: 'file' as const, size: 5 }))
    const source: HealthSource = {
      list: async (dir) => (dir === '/made-card' ? entries : []),
      read: async (_path, offset, length) => Buffer.from('hello').subarray(offset, offset + length),
    }
    const started = Date.now()
    const result = await checkCardHealth(source, '/made-card')
    const list = buildProblemList({ partitions: [], health: result, space: emptySpace() })
    expect(result.checked).toBe(40_000)
    expect(result.stopped).toBe(false)
    expect(list.items).toEqual([])
    expect(list.ok).toContain('Damaged files')
    // Stopped: the same card, the check stopped by the person before it reads a file.
    const ac = new AbortController()
    ac.abort()
    const stopped = await checkCardHealth(source, '/made-card', { signal: ac.signal })
    const stoppedList = buildProblemList({ partitions: [], health: stopped, space: emptySpace() })
    expect(stopped.stopped).toBe(true)
    expect(stoppedList.ok).not.toContain('Damaged files')
    expect(stoppedList.items.some((i) => i.status === 'unknown' && /stopped early/.test(i.sentence))).toBe(true)
    expect(Date.now() - started).toBeLessThan(20_000)
  })
})

describe('what could not be read is unknown, never fine', () => {
  it('a file list that could not run, and a damaged-files check that could not run, are unknown', () => {
    const list = buildProblemList({ partitions: null, health: null, space: emptySpace() })
    expect(list.items.map((i) => i.status)).toEqual(['unknown', 'unknown'])
    expect(list.ok).not.toContain('Card file list')
    expect(list.ok).not.toContain('Damaged files')
  })

  it('a file or folder that could not be read is unknown, and the damaged-files check is not called fine', () => {
    const list = buildProblemList({ partitions: [], health: health({ couldNotRead: ['made-up-folder'] }), space: emptySpace() })
    const unknownItem = list.items.find((i) => i.status === 'unknown')
    expect(unknownItem?.sentence).toMatch(/not the same as fine/)
    expect(list.ok).not.toContain('Damaged files')
  })

  it('a Space Saver line that could not be read is unknown, never 0', () => {
    const space = emptySpace()
    space.lines[0] = { ...space.lines[0]!, status: 'unreadable', problem: 'made-up' }
    const list = buildProblemList({ partitions: [], health: health({}), space })
    expect(list.items.some((i) => i.status === 'unknown' && /Couldn't read the duplicate games list/.test(i.sentence))).toBe(true)
    expect(list.ok).not.toContain('Duplicate games')
  })

  it('a clock that cannot be read is unknown, and a clock that was not asked is said so in a note', () => {
    const unread = buildProblemList({ partitions: [], health: health({}), space: emptySpace(), clock: null })
    expect(unread.items.some((i) => i.status === 'unknown' && i.title === 'Clock')).toBe(true)
    const notAsked = buildProblemList({ partitions: [], health: health({}), space: emptySpace() })
    expect(notAsked.notes.some((n) => /not in this list, because it was not asked/.test(n))).toBe(true)
  })
})

describe('a clean card', () => {
  it('a card that is clean in every check gives an empty list and says what was checked', () => {
    const list = buildProblemList({
      partitions: [partition(0, { verdict: 'fine' })],
      health: health({}),
      space: emptySpace(),
      clock: { now: Date.now(), computer: 'Europe/Berlin', known: ['Europe/Berlin'], setClock: true, cardZone: 'Europe/Berlin', helperOnCard: true },
    })
    expect(list.items).toEqual([])
    expect(list.ok).toEqual(['Card file list', 'Damaged files', 'Clock', 'Duplicate games', 'Mac leftovers'])
  })
})

describe('Space Saver lines: one entry per kind', () => {
  const line = (id: 'duplicates' | 'mac-leftovers' | 'unused-pictures' | 'unused-videos', status: 'found' | 'unreadable' | 'nothing', files = 2) => ({
    id,
    label: id,
    sureness: 'safe' as const,
    where: 'Space Saver',
    status,
    bytes: files * 1024,
    files: status === 'unreadable' ? 0 : files,
    problem: null,
  })
  it('unused pictures and videos are not shown as duplicate games, found or unreadable', () => {
    const space: SpaceSaverReport = { lines: [line('unused-pictures', 'found', 5), line('unused-videos', 'unreadable')], totalBytes: 0, totalFiles: 0, notes: [] }
    const list = buildProblemList({ partitions: [], health: health({}), space })
    expect(list.items.some((i) => i.title === 'Duplicate games')).toBe(false)
    expect(list.ok).not.toContain('Duplicate games')
  })
  it('a kind that appears twice is one entry: found and unreadable never both show as duplicate games', () => {
    const space: SpaceSaverReport = { lines: [line('duplicates', 'found', 3), line('duplicates', 'unreadable')], totalBytes: 0, totalFiles: 0, notes: [] }
    const list = buildProblemList({ partitions: [], health: health({}), space })
    const dupes = list.items.filter((i) => i.title === 'Duplicate games')
    expect(dupes).toHaveLength(1)
    expect(dupes[0]!.status).toBe('problem')
  })
  it('the unknown group uses one short line per item, and the damaged count says the true number', () => {
    const list = buildProblemList({ partitions: [], health: health({ couldNotRead: ['made-up-folder'] }), space: emptySpace() })
    const u = list.items.find((i) => i.status === 'unknown')!
    expect(u.short).toMatch(/^Damaged files: /)
    expect(u.short!.length).toBeLessThan(70)
  })
})

describe('duplicate groups the app cannot choose for', () => {
  it('are listed as a problem, with "choose which to keep", even when no copy can be put away', () => {
    const space: SpaceSaverReport = {
      lines: [
        { id: 'duplicates', label: 'Duplicate games', sureness: 'your-choice', where: 'Space Saver', status: 'nothing', bytes: 0, files: 0, problem: null, undecided: 2 },
        { id: 'mac-leftovers', label: 'Mac leftovers', sureness: 'safe', where: 'Mac leftovers', status: 'nothing', bytes: 0, files: 0, problem: null },
      ],
      totalBytes: 0,
      totalFiles: 0,
      notes: [],
    }
    const list = buildProblemList({ space })
    const dup = list.items.find((i) => i.id === 'duplicates')!
    expect(dup.status).toBe('problem')
    expect(dup.count).toBe(2)
    expect(dup.sentence).toContain('2 groups of copies')
    expect(dup.what).toContain('Choose which copy to keep')
    expect(list.ok).not.toContain('Duplicate games')
  })

  it('a card with no duplicates at all is still shown as fine', () => {
    const list = buildProblemList({ space: emptySpace() })
    expect(list.ok).toContain('Duplicate games')
  })
})

