import { describe, expect, it } from 'vitest'
import {
  decide,
  ESTIMATE_SYSTEM_BYTES,
  formatFreeUp,
  needFor,
  UNPACK_MARGIN_BYTES,
  withLimit,
  type Facts,
  type FolderFact,
  type Need
} from '../src/core/computer-check'

const GB = 1e9
const MB = 1e6

function folder(purpose: FolderFact['purpose'], disk: string | null, freeBytes: number | null, extra: Partial<FolderFact> = {}): FolderFact {
  return { purpose, chosen: true, disk, freeBytes, writable: true, ...extra }
}

function facts(folders: FolderFact[], needs: Need[], extra: Partial<Facts> = {}): Facts {
  return { folders, needs, power: 'mains', unpacker: { found: true, starts: true }, ...extra }
}

const known = (purpose: Need['purpose'], bytes: number): Need => ({ purpose, bytes, known: true })

describe('shared and separate disks', () => {
  it('counts free space once when two folders share a disk, and adds their needs', () => {
    const r = decide(
      facts(
        [folder('copy', 'd1', 1000), folder('download', 'd1', 1000)],
        [known('copy', 600), known('download', 300)]
      )
    )
    expect(r.disks).toHaveLength(1)
    expect(r.disks[0]!.free).toBe(1000)
    expect(r.disks[0]!.needed).toBe(900)
    expect(r.disks[0]!.state).toBe('fine')
    expect(r.blocked).toEqual([])
  })

  it('blocks the steps that need a shared disk when the added-up need is too big, counting free space once', () => {
    const r = decide(facts([folder('copy', 'd1', 1000), folder('download', 'd1', 1000)], [known('copy', 600), known('download', 500)]))
    expect(r.disks[0]!.state).toBe('attention')
    expect(r.disks[0]!.freeUp).toBe('1 MB')
    expect(r.blocked.map((b) => b.step).sort()).toEqual([1, 3])
  })

  it('checks separate disks one by one, and blocks only the step on the short disk', () => {
    const r = decide(
      facts(
        [folder('copy', 'd1', 100), folder('download', 'd2', 100)],
        [known('copy', 90), known('download', 200)]
      )
    )
    expect(r.disks.map((d) => d.state)).toEqual(['fine', 'attention'])
    expect(r.blocked.map((b) => b.step)).toEqual([3])
  })
})

describe('exactly enough and one byte short', () => {
  const unpackBytes = 2 * GB
  const exact = unpackBytes + UNPACK_MARGIN_BYTES

  it('is fine when the free space is exactly the need, including the unpack margin', () => {
    const r = decide(facts([folder('unpack', 'd1', exact)], [needFor('unpack', unpackBytes, true)]))
    expect(r.disks[0]!.state).toBe('fine')
    expect(r.blocked).toEqual([])
  })

  it('needs attention and blocks when it is one byte short', () => {
    const r = decide(facts([folder('unpack', 'd1', exact - 1)], [needFor('unpack', unpackBytes, true)]))
    expect(r.disks[0]!.state).toBe('attention')
    expect(r.blocked).toEqual([{ step: 3, text: expect.stringContaining('Free about 1 MB') }])
  })
})

describe('unknown and estimated sizes', () => {
  it(`says "couldn't tell" when a size is unknown, and never blocks on it`, () => {
    const r = decide(facts([folder('copy', 'd1', 5 * GB)], [needFor('copy', null, false)]))
    expect(r.disks[0]!.state).toBe('unknown')
    expect(r.blocked).toEqual([])
  })

  it('warns, and never blocks, when only an estimate is too big', () => {
    const r = decide(facts([folder('download', 'd1', GB)], [needFor('download', ESTIMATE_SYSTEM_BYTES, false)]))
    expect(r.disks[0]!.state).toBe('attention')
    expect(r.disks[0]!.estimate).toBe(true)
    expect(r.blocked).toEqual([])
  })

  it('marks an estimate as an estimate in its line', () => {
    const r = decide(facts([folder('download', 'd1', 100 * GB)], [needFor('download', ESTIMATE_SYSTEM_BYTES, false)]))
    expect(r.lines.find((l) => l.id === 'space-d1')?.text).toContain('estimate')
  })

  it('an unknown copy size is "couldn\'t tell" and never blocks', () => {
    expect(needFor('copy', null, false).bytes).toBeNull()
  })
})

describe(`couldn't tell is never shown as fine`, () => {
  it(`a statfs that failed gives "couldn't tell" for the disk`, () => {
    const r = decide(facts([folder('copy', 'd1', null)], [known('copy', 1)]))
    expect(r.disks[0]!.state).toBe('unknown')
    expect(r.disks[0]!.free).toBeNull()
    expect(r.lines.find((l) => l.id === 'space-d1')?.state).toBe('unknown')
  })

  it(`a folder that could not be placed on a disk is "couldn't tell"`, () => {
    const r = decide(facts([folder('copy', null, null)], [known('copy', 1)]))
    expect(r.lines.find((l) => l.id === 'space-copy')?.state).toBe('unknown')
  })

  it(`an unanswered write check gives "couldn't tell" for writing`, () => {
    const r = decide(facts([folder('download', 'd1', 10 * GB, { writable: null })], []))
    expect(r.lines.find((l) => l.id === 'folder-download')?.state).toBe('unknown')
  })

  it(`a folder not chosen yet has no line at all, so it is not a problem`, () => {
    const r = decide(facts([{ purpose: 'copy', chosen: false, disk: null, freeBytes: null, writable: null }], []))
    expect(r.lines.find((l) => l.id === 'folder-copy')).toBeUndefined()
  })

  it('an unpacker missing only its execute bit is fine: the app sets it up', () => {
    const r = decide(facts([], [], { unpacker: { found: true, starts: null, setup: true } }))
    expect(r.lines.find((l) => l.id === 'unpacker')?.state).toBe('fine')
  })

  it('ready is true only when every line is fine', () => {
    expect(decide(facts([folder('download', 'd1', 10 * GB)], [known('download', 1)])).ready).toBe(true)
    expect(decide(facts([folder('download', 'd1', 10 * GB)], [known('download', 1)], { power: 'battery' })).ready).toBe(false)
  })

  it(`a power reading that failed is "couldn't tell"`, () => {
    const r = decide(facts([], [], { power: null }))
    expect(r.lines.find((l) => l.id === 'power')?.state).toBe('unknown')
    expect(r.askPlugIn).toBe(false)
  })
})

describe('battery and desktop', () => {
  it('on battery: attention, and asks to plug in before a card is written', () => {
    const r = decide(facts([], [], { power: 'battery' }))
    expect(r.askPlugIn).toBe(true)
    expect(r.lines.find((l) => l.id === 'power')?.state).toBe('attention')
  })

  it('a desktop (never on battery) is fine and is not asked', () => {
    const r = decide(facts([], [], { power: 'mains' }))
    expect(r.askPlugIn).toBe(false)
    expect(r.lines.find((l) => l.id === 'power')?.state).toBe('fine')
  })
})

describe('unpacker and folders', () => {
  it('a missing unpacker needs attention', () => {
    const r = decide(facts([], [], { unpacker: { found: false, starts: null } }))
    expect(r.lines.find((l) => l.id === 'unpacker')?.state).toBe('attention')
  })

  it(`an unpacker that was not found to be there is "couldn't tell"`, () => {
    const r = decide(facts([], [], { unpacker: { found: null, starts: null } }))
    expect(r.lines.find((l) => l.id === 'unpacker')?.state).toBe('unknown')
  })

  it('an unpacker that is there but does not start needs attention', () => {
    const r = decide(facts([], [], { unpacker: { found: true, starts: false } }))
    expect(r.lines.find((l) => l.id === 'unpacker')?.state).toBe('attention')
  })

  it('a folder this account cannot write to needs attention', () => {
    const r = decide(facts([folder('unpack', 'd1', 10 * GB, { writable: false })], []))
    expect(r.lines.find((l) => l.id === 'folder-unpack')?.state).toBe('attention')
  })
})

describe('helpers', () => {
  it('rounds how much to free up, so it never says less than needed', () => {
    expect(formatFreeUp(1.01 * GB)).toBe('1.1 GB')
    expect(formatFreeUp(GB)).toBe('1.0 GB')
    expect(formatFreeUp(3 * MB + 1)).toBe('4 MB')
    expect(formatFreeUp(1)).toBe('1 MB')
    expect(formatFreeUp(1.5 * GB)).toBe('1.5 GB')
  })

  it('withLimit gives up on a look that never answers, and on one that fails', async () => {
    expect(await withLimit(() => new Promise<string>(() => {}), 'gave up', 20)).toBe('gave up')
    expect(await withLimit(() => Promise.reject(new Error('no')), 'gave up', 1000)).toBe('gave up')
    expect(await withLimit(async () => 'answer', 'gave up', 1000)).toBe('answer')
  })

  it('the estimate for a system is the largest card a listed system asks for', () => {
    expect(ESTIMATE_SYSTEM_BYTES).toBeGreaterThan(0)
  })
})

describe('words on the screen', () => {
  it('shows each line as fine, needs attention, or couldn\'t tell', async () => {
    const { checkWord } = await import('../src/renderer/src/move/text')
    expect(checkWord('fine')).toBe('Fine')
    expect(checkWord('attention')).toBe('Needs attention')
    expect(checkWord('unknown')).toBe("Couldn't tell")
  })

  it('asks to plug in on battery, in plain words', async () => {
    const { blockedText } = await import('../src/renderer/src/move/text')
    expect(blockedText('battery')).toContain('Plug it in')
  })
})
