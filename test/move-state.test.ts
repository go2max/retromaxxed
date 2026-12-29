import { describe, expect, it } from 'vitest'
import {
  canGoTo,
  furthestStep,
  MOVE_STATE_VERSION,
  newMoveState,
  readMoveState,
  verdictFor,
  viewOf,
  type ImageRecord,
  type OldCardRecord, findGamesCard, findNewCard, findOldCard, forgetNewCard } from '../src/main/move-state'
import type { CardReport, Drive } from '../src/core/types'

const NOW = new Date('2026-12-27T10:00:00Z')
const report = { driveId: 'sample' } as unknown as CardReport
const oldCard: OldCardRecord = {
  id: 'sample',
  name: 'Sample card',
  size: 64_000_000_000,
  partitions: [{ label: 'BOOT', filesystem: 'FAT32', size: 117_000_000, mountPath: null }],
  identity: { size: 64_000_000_000, partitions: [], hardware: [], historyNames: [] },
  screenKeys: [],
  board: null,
  report
}
const image: ImageRecord = {
  path: '/work/Practice image.img',
  original: '/work/Practice image.img',
  name: 'Practice image.img',
  size: 3 * 1024 * 1024,
  sha256: 'a'.repeat(64),
  sha1: 'b'.repeat(40),
  partitions: [
    { type: 0x0c, start: 1024 * 1024, size: 512 * 1024 },
    { type: 0x83, start: 2 * 1024 * 1024, size: 512 * 1024 }
  ],
  practice: true
}
const card = (over: Partial<Drive> = {}): Drive => ({
  id: '/dev/sdy',
  name: 'Practice card 16 GB',
  size: 16_000_000_000,
  bus: 'usb',
  removable: true,
  system: false,
  partitions: [{ label: 'OLD-FILES', filesystem: 'FAT32', size: 1_000_000_000, mountPath: null }],
  ...over
})

describe('saved flow file', () => {
  it('reads a state it wrote, and gives the tried list a default', () => {
    const state = newMoveState(false, oldCard, NOW)
    const raw = JSON.parse(JSON.stringify(state)) as Record<string, unknown>
    delete raw.tried
    const read = readMoveState(raw)
    expect(read).not.toBeNull()
    expect(read!.tried).toEqual([])
    expect(read!.step).toBe(1)
  })

  it('ignores another version, a bad step and a broken shape', () => {
    const state = newMoveState(false, oldCard, NOW)
    expect(readMoveState({ ...state, version: MOVE_STATE_VERSION + 1 })).toBeNull()
    expect(readMoveState({ ...state, step: 8 })).toBeNull()
    expect(readMoveState({ ...state, step: 0 })).toBeNull()
    expect(readMoveState({ ...state, oldCard: { ...oldCard, partitions: 'nope' } })).toBeNull()
    expect(readMoveState(null)).toBeNull()
    expect(readMoveState('text')).toBeNull()
  })
})

describe('steps', () => {
  it('opens only as far as the finished steps allow, and lets the person go back', () => {
    const state = newMoveState(true, oldCard, NOW)
    expect(furthestStep(state)).toBe(1)
    expect(canGoTo(state, 2)).toBe(false)
    state.copy.skipped = true
    expect(furthestStep(state)).toBe(2)
    state.systemId = 'darkosre'
    state.image = image
    expect(furthestStep(state)).toBe(4)
    expect(canGoTo(state, 1)).toBe(true)
    expect(canGoTo(state, 5)).toBe(false)
  })

  it('a finished copy counts as finished, but a skip alone does not stop the copy from being done later', () => {
    const state = newMoveState(false, oldCard, NOW)
    state.copy.done = true
    expect(furthestStep(state)).toBe(2)
  })

  it('shows only what the window may see: no report, no identity, no partition mount paths', () => {
    const state = newMoveState(false, oldCard, NOW)
    const view = viewOf(state, false, true, true)
    expect(JSON.stringify(view)).not.toContain('identity')
    expect(JSON.stringify(view)).not.toContain('"report"')
    expect(view.oldCard).toEqual({ name: 'Sample card', size: 64_000_000_000, partitions: oldCard.partitions, present: true })
    expect(view.allowCardWriting).toBe(false)
    expect(view.flashingEnabled).toBe(true)
  })
})

describe('card verdicts', () => {
  const linux = 'linux' as const
  const minCardBytes = 8_000_000_000

  it('accepts a card big enough for the system', () => {
    const drive = card()
    expect(verdictFor(drive, [drive], image, oldCard, minCardBytes, [], linux)).toEqual({ ok: true })
  })

  it('gives the reason for a card that is too small', () => {
    const drive = card({ size: 2_000_000_000 })
    const verdict = verdictFor(drive, [drive], image, oldCard, minCardBytes, [], linux)
    expect(verdict).toEqual({ ok: false, reason: 'Too small for this system. It needs a card of at least 8 GB.' })
  })

  it('refuses the card the flow is moving from', () => {
    const old = card({ id: '/dev/sdx', name: 'Old card' })
    const source: OldCardRecord = { ...oldCard, id: '/dev/sdx', size: old.size, partitions: old.partitions }
    const verdict = verdictFor(old, [old], image, source, minCardBytes, [], linux)
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.reason).toMatch(/old card/)
  })

  it("refuses the computer's own drive, in words", () => {
    const drive = card({ system: true, removable: false })
    const verdict = verdictFor(drive, [drive], image, oldCard, minCardBytes, [], linux)
    expect(verdict).toEqual({ ok: false, reason: "This is your computer's own drive. It is never written." })
  })
})

describe('telling the old and the new card apart', () => {
  const sizes = (...list: number[]) => list.map((size) => ({ label: null, filesystem: null, size, mountPath: null }))
  const old = card({ id: '/dev/sdb', size: 64_000_000_000, partitions: sizes(100, 200, 300) })
  const state = () => {
    const s = newMoveState(false, { ...oldCard, id: old.id, size: old.size, partitions: old.partitions }, NOW)
    const written = card({ id: '/dev/sdb', size: 32_000_000_000, partitions: sizes(100, 200) })
    s.written = { card: { id: written.id, name: written.name, size: written.size, partitions: written.partitions }, imageSha256: 'a'.repeat(64), by: 'app' }
    return s
  }

  it('finds the new card in the one reader both cards use, also after its first start changed it', () => {
    const grown = card({ id: '/dev/sdb', size: 32_000_000_000, partitions: sizes(100, 200, 31_000) })
    expect(findNewCard(state(), [grown])).toBe(grown)
    expect(findOldCard(state(), [grown])).toBeNull()
  })

  it('never takes the old card for the new one, even in the slot the new card was written in', () => {
    expect(findNewCard(state(), [old])).toBeNull()
    expect(findOldCard(state(), [{ ...old, id: '/dev/sdq' }])?.id).toBe('/dev/sdq')
  })

  it('does not guess between two cards that could both be the new one', () => {
    const a = card({ id: '/dev/sdc', size: 32_000_000_000, partitions: sizes(1) })
    const b = card({ id: '/dev/sdd', size: 32_000_000_000, partitions: sizes(2) })
    expect(findNewCard(state(), [a, b])).toBeNull()
  })

  it('an empty card of the same size is not written, and the reason says what to do', () => {
    const empty = card({ id: '/dev/sdb', size: old.size, partitions: [] })
    const verdict = verdictFor(empty, [empty], image, state().oldCard, 8_000_000_000, [], 'linux')
    expect(verdict).toMatchObject({ ok: false, reason: expect.stringMatching(/empty and exactly the same size.*Format it/) })
    expect(findOldCard(state(), [empty])).toBeNull()
  })

  it('a card written again starts its later steps again', () => {
    const s = state()
    s.model = { folder: 'x', board: 'X' }
    s.tried = [s.model]
    s.started = true
    s.bring = { copied: 1, skipped: 0, bytes: 1, problems: [] }
    forgetNewCard(s)
    expect(s).toMatchObject({ written: null, model: null, tried: [], started: false, bring: null })
  })
})

describe('the games choice in the saved file', () => {
  const sizes = (...list: number[]) => list.map((size) => ({ label: null, filesystem: null, size, mountPath: null }))
  const gamesRef = { id: '/dev/sdg', name: 'Games card', size: 8_000_000_000, partitions: [{ label: 'ROMS2', filesystem: 'exFAT', size: 7_900_000_000, mountPath: null }] }

  it('a file saved before the choice existed loads, with the choice not yet made', () => {
    const state = newMoveState(false, oldCard, NOW)
    const raw = JSON.parse(JSON.stringify(state)) as Record<string, unknown>
    delete raw.gamesCard
    const read = readMoveState(raw)
    expect(read).not.toBeNull()
    expect(read!.gamesCard).toBeNull()
  })

  it('keeps a valid choice, both the system card and a games card, and an open choice with no card yet', () => {
    for (const gamesCard of [{ choice: 'same' }, { choice: 'separate', card: null }, { choice: 'separate', card: gamesRef }]) {
      const raw = JSON.parse(JSON.stringify({ ...newMoveState(false, oldCard, NOW), gamesCard })) as unknown
      expect(readMoveState(raw)?.gamesCard).toEqual(gamesCard)
    }
  })

  it('ignores a tampered choice: the whole file is refused rather than trusted', () => {
    const bad: unknown[] = [
      { choice: 'elsewhere' },
      { choice: 'separate', card: 'C:\\games' },
      { choice: 'separate', card: { ...gamesRef, partitions: 'many' } },
      { choice: 'separate', card: { ...gamesRef, id: 42 } },
      'same'
    ]
    for (const gamesCard of bad) {
      const raw = JSON.parse(JSON.stringify(newMoveState(false, oldCard, NOW))) as Record<string, unknown>
      raw.gamesCard = gamesCard
      expect(readMoveState(raw), JSON.stringify(gamesCard)).toBeNull()
    }
  })

  it('a written-again new card clears the games choice too', () => {
    const s = newMoveState(false, oldCard, NOW)
    s.gamesCard = { choice: 'separate', card: gamesRef }
    forgetNewCard(s)
    expect(s.gamesCard).toBeNull()
  })

  it('shows the window only the games card name and size, never its partitions or a path', () => {
    const s = newMoveState(false, oldCard, NOW)
    s.gamesCard = { choice: 'separate', card: { ...gamesRef, partitions: [{ label: 'ROMS2', filesystem: 'exFAT', size: 1, mountPath: '/Volumes/ROMS2' }] } }
    const view = viewOf(s, false, false, true)
    expect(view.gamesCard).toEqual({ choice: 'separate', card: { name: 'Games card', size: 8_000_000_000 } })
    expect(JSON.stringify(view)).not.toContain('/Volumes')
    expect(viewOf(newMoveState(false, oldCard, NOW), false, false, true).gamesCard).toBeNull()
  })

  it('finds the games card by size, layout and labels, never by drive id, and never the old card', () => {
    const s = newMoveState(false, oldCard, NOW)
    s.gamesCard = { choice: 'separate', card: gamesRef }
    const same = card({ id: '/dev/sdx', size: 8_000_000_000, partitions: [{ label: 'ROMS2', filesystem: 'exFAT', size: 7_900_000_000, mountPath: '/m' }] })
    expect(findGamesCard(s, [same])).toEqual({ status: 'one', drive: same })
    const other = card({ id: '/dev/sdy', size: 8_000_000_000, partitions: [{ label: 'ROMS2', filesystem: 'exFAT', size: 7_900_000_000, mountPath: '/m2' }] })
    expect(findGamesCard(s, [same, other])).toEqual({ status: 'ambiguous' })
    expect(findGamesCard(s, [card({ size: 16_000_000_000, partitions: sizes(1) })])).toEqual({ status: 'none' })
    s.gamesCard = null
    expect(findGamesCard(s, [same])).toEqual({ status: 'none' })
  })

  it('a same-size card with one partition is never taken for the written system card', () => {
    const s = newMoveState(false, { ...oldCard, size: 64_000_000_000, partitions: sizes(100, 200) }, NOW)
    s.written = { card: { id: '/dev/sdb', name: 'System', size: 8_000_000_000, partitions: sizes(100, 200) }, imageSha256: 'a'.repeat(64), by: 'app' }
    const games = card({ id: '/dev/sdb', size: 8_000_000_000, partitions: [{ label: 'ROMS2', filesystem: 'exFAT', size: 7_900_000_000, mountPath: null }] })
    expect(findNewCard(s, [games])).toBeNull()
    const system = card({ id: '/dev/sdb', size: 8_000_000_000, partitions: [{ label: 'BOOT', filesystem: 'FAT32', size: 100, mountPath: null }, { label: 'EASYROMS', filesystem: 'ext4', size: 7_000_000_000, mountPath: null }] })
    expect(findNewCard(s, [system, games])).toBe(system)
  })
})
