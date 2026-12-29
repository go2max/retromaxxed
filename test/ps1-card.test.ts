import { describe, expect, it } from 'vitest'
import { BLOCK_BYTES, CARD_BYTES, FRAME_BYTES, frameChecksum, inspectCard, makeEmptyCard, repairCard } from '../src/core/ps1-card'

// Cards are built here from the layout in the PSX-SPX reference. No game data and no real save.

/** XOR one byte in place (the test's way of damaging a byte). */
function xorAt(buf: Buffer, at: number, value: number): void {
  buf.writeUInt8((buf[at] ?? 0) ^ value, at)
}

interface SaveSpec {
  block: number
  blocks?: number[]
  code?: string
  title?: Buffer | null
}

/** A formatted card with the given saves. Save data is filled with a fixed pattern. */
function buildCard(saves: SaveSpec[]): Buffer {
  const card = makeEmptyCard()
  for (const save of saves) {
    const blocks = save.blocks ?? [save.block]
    blocks.forEach((b, i) => {
      const at = b * FRAME_BYTES
      card[at] = blocks.length === 1 ? 0x51 : i === 0 ? 0x51 : i === blocks.length - 1 ? 0x53 : 0x52
      card.writeUInt32LE(blocks.length * BLOCK_BYTES, at + 4)
      card.writeUInt16LE(i === blocks.length - 1 ? 0xffff : blocks[i + 1]! - 1, at + 8)
      card.write(save.code ?? 'BASCUS-94163SAVE', at + 10, 'latin1')
      card[at + 127] = frameChecksum(card, b)
      // Title frame in the first block, then data.
      const start = b * BLOCK_BYTES
      if (i === 0) {
        card.write('SC', start, 'latin1')
        card[start + 2] = 0x11
        card[start + 3] = blocks.length
        if (save.title !== null) (save.title ?? Buffer.from([0x83, 0x65, 0x83, 0x58, 0x83, 0x67])).copy(card, start + 4)
      }
      for (let k = 0; k < BLOCK_BYTES; k++) {
        if (i === 0 && k < 128) continue
        card[start + k] = (b * 31 + k * 7) & 0xff
      }
    })
  }
  return card
}

function setDirectory(card: Buffer, block: number, edit: (at: number) => void, fixChecksum = true): void {
  const at = block * FRAME_BYTES
  edit(at)
  if (fixChecksum) card[at + 127] = frameChecksum(card, block)
}

describe('reading a card', () => {
  it('lists two saves on a good card, with product codes and Japanese titles', () => {
    const card = buildCard([
      { block: 1, code: 'BASCUS-94163ONE' },
      { block: 2, blocks: [2, 3], code: 'SLUS-00594TWO' }
    ])
    const report = inspectCard(card)
    expect(report.readable).toBe(true)
    expect(report.state).toBe('formatted')
    expect(report.problems).toEqual([])
    expect(report.fixes).toEqual([])
    expect(report.saves.map((s) => [s.block, s.blocks, s.bytes, s.productCode])).toEqual([
      [1, [1], BLOCK_BYTES, 'BASCUS-94163ONE'],
      [2, [2, 3], 2 * BLOCK_BYTES, 'SLUS-00594TWO']
    ])
    expect(report.saves[0]!.title).toBe('テスト')
    expect(report.saves[0]!.titleState).toBe('read')
  })

  it('says a wrong size is wrong and reads nothing else', () => {
    const report = inspectCard(Buffer.alloc(CARD_BYTES - 1, 0x11))
    expect(report.state).toBe('not-a-card')
    expect(report.readable).toBe(false)
    expect(report.problems[0]!.code).toBe('wrong-size')
  })

  it('says a card of all 00 or all FF is blank, not fine', () => {
    expect(inspectCard(Buffer.alloc(CARD_BYTES, 0)).problems[0]!.code).toBe('unformatted')
    expect(inspectCard(Buffer.alloc(CARD_BYTES, 0xff)).state).toBe('blank')
  })

  it('reports no header when MC is missing', () => {
    const card = buildCard([{ block: 1 }])
    card[0] = 0x58
    expect(inspectCard(card).problems.map((p) => p.code)).toContain('no-header')
  })

  it('reports a broken chain that points at a slot which is not part of a save', () => {
    const card = buildCard([{ block: 1, blocks: [1, 2] }])
    setDirectory(card, 2, (at) => (card[at] = 0xa0))
    const report = inspectCard(card)
    expect(report.saves).toEqual([])
    expect(report.problems.map((p) => p.code)).toContain('broken-chain')
  })

  it('reports a chain that loops back on itself', () => {
    const card = buildCard([{ block: 1, blocks: [1, 2] }])
    setDirectory(card, 2, (at) => card.writeUInt16LE(1, at + 8))
    expect(inspectCard(card).problems.map((p) => p.code)).toContain('looping-chain')
  })

  it('reports two saves that claim one block', () => {
    const card = buildCard([{ block: 1, blocks: [1, 2] }, { block: 3, blocks: [3, 2] }])
    expect(inspectCard(card).problems.map((p) => p.code)).toContain('shared-block')
  })

  it('reports a save whose size does not match its blocks', () => {
    const card = buildCard([{ block: 1, blocks: [1, 2] }])
    setDirectory(card, 1, (at) => card.writeUInt32LE(BLOCK_BYTES, at + 4))
    expect(inspectCard(card).problems.map((p) => p.code)).toContain('bad-size')
  })

  it('reports a block marked as part of a save that no save reaches', () => {
    const card = buildCard([])
    setDirectory(card, 5, (at) => (card[at] = 0x53))
    expect(inspectCard(card).problems.map((p) => p.code)).toContain('orphan-block')
  })

  it('reports a save with no title frame and does not invent a title', () => {
    const card = buildCard([{ block: 1, title: null }])
    card.write('XX', BLOCK_BYTES, 'latin1')
    const save = inspectCard(card).saves[0]!
    expect(save.title).toBeNull()
    expect(save.titleState).toBe('no-title-frame')
  })

  it('never calls a save block damaged for a checksum: data frames have none', () => {
    const card = buildCard([{ block: 1 }])
    xorAt(card, BLOCK_BYTES + 127, 0xff)
    expect(inspectCard(card).problems).toEqual([])
  })
})

describe('repairing a card', () => {
  it('fixes a header check byte when the header is otherwise empty, and changes nothing else', () => {
    const card = buildCard([{ block: 1 }])
    card[127] = 0x00
    const { bytes, fixed } = repairCard(card)
    expect(fixed).toEqual([{ frame: 0, from: 0x00, to: 0x0e }])
    expect(bytes[127]).toBe(0x0e)
    expect(Buffer.compare(bytes.subarray(0, 127), card.subarray(0, 127))).toBe(0)
    expect(bytes.length).toBe(card.length)
  })

  it('fixes a directory check byte whose entry looks right', () => {
    const card = buildCard([{ block: 1 }])
    xorAt(card, FRAME_BYTES + 127, 0x42)
    const { bytes, fixed } = repairCard(card)
    expect(fixed.map((f) => f.frame)).toEqual([1])
    expect(inspectCard(bytes).problems).toEqual([])
  })

  it('does not fix a directory entry whose contents are not plausible, and says so', () => {
    const card = buildCard([])
    card[3 * FRAME_BYTES] = 0x77
    xorAt(card, 3 * FRAME_BYTES + 127, 0x01)
    const { fixed } = repairCard(card)
    expect(fixed).toEqual([])
    const codes = inspectCard(card).problems.map((p) => p.code)
    expect(codes).toContain('bad-state')
    expect(codes).toContain('directory-checksum')
  })

  it('changes no save byte, and reads back clean after the repair', () => {
    const card = buildCard([{ block: 1, blocks: [1, 2] }, { block: 4, code: 'SCUS-94900ABC' }])
    card[127] = 0x09
    xorAt(card, FRAME_BYTES * 4 + 127, 0x10)
    const { bytes } = repairCard(card)
    const changed: number[] = []
    for (let i = 0; i < card.length; i++) if (bytes[i] !== card[i]) changed.push(i)
    const allowed = new Set([127, 4 * FRAME_BYTES + 127])
    expect(changed.every((i) => allowed.has(i))).toBe(true)
    expect(changed.length).toBe(2)
    expect(inspectCard(bytes).problems).toEqual([])
    expect(inspectCard(bytes).saves.map((s) => s.productCode)).toEqual(['BASCUS-94163SAVE', 'SCUS-94900ABC'])
  })

  it('keeps the original bytes intact: the repair works on a copy', () => {
    const card = buildCard([{ block: 1 }])
    const before = Buffer.from(card)
    repairCard(card)
    expect(Buffer.compare(card, before)).toBe(0)
  })

  it('finds nothing to fix on a card that is already right', () => {
    const card = buildCard([{ block: 1 }])
    expect(repairCard(card).fixed).toEqual([])
  })
})

describe('making a card', () => {
  it('makes a formatted empty card that reads back clean', () => {
    const card = makeEmptyCard()
    expect(card.length).toBe(CARD_BYTES)
    expect(card[0]).toBe(0x4d)
    expect(card[1]).toBe(0x43)
    expect(card[127]).toBe(0x0e)
    const report = inspectCard(card)
    expect(report.state).toBe('formatted')
    expect(report.problems).toEqual([])
    expect(report.saves).toEqual([])
  })
})

describe('many cards, hostile bytes', () => {
  // A small seeded generator, so a failure can be run again.
  let seed = 20261229
  const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff

  it('reads 500 generated cards with random faults without a crash, and keeps save bytes in every repair', () => {
    for (let n = 0; n < 500; n++) {
      const card = buildCard([{ block: 1 + (n % 5), code: `SLUS-${String(n).padStart(5, '0')}` }])
      if (next() < 0.3) xorAt(card, 127, 1 + Math.floor(next() * 254))
      if (next() < 0.3) xorAt(card, (1 + (n % 5)) * FRAME_BYTES + 127, 0x33)
      if (next() < 0.1) card[(1 + (n % 5)) * FRAME_BYTES] = Math.floor(next() * 256)
      const report = inspectCard(card)
      expect(report.saves.length).toBeLessThanOrEqual(15)
      const { bytes } = repairCard(card)
      for (let i = 0; i < card.length; i++) {
        if (bytes[i] === card[i]) continue
        expect(i % FRAME_BYTES).toBe(127)
        expect(Math.floor(i / FRAME_BYTES)).toBeLessThanOrEqual(15)
      }
    }
  })

  it('reads random bytes of the right size without a crash', () => {
    for (let n = 0; n < 20; n++) {
      const bytes = Buffer.alloc(CARD_BYTES)
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(next() * 256)
      expect(() => repairCard(bytes)).not.toThrow()
      expect(() => inspectCard(bytes)).not.toThrow()
    }
  })
})
