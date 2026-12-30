import { describe, expect, it } from 'vitest'
import { BLOCK_BYTES, CARD_BYTES, FRAME_BYTES, frameChecksum, inspectCard, repairCard } from '../src/core/ps1-card'

/** A made-up card: header, 15 directory entries (one 8 KB save each), and each save's own bytes. */
function madeCard(): Buffer {
  const card = Buffer.alloc(CARD_BYTES, 0)
  card.write('MC', 0, 'latin1')
  card[127] = frameChecksum(card, 0)
  for (let slot = 1; slot <= 15; slot++) {
    const frame = slot * FRAME_BYTES
    card.writeUInt32LE(0x51, frame)
    card.writeUInt32LE(BLOCK_BYTES, frame + 4)
    card.writeUInt16LE(0xffff, frame + 8)
    card.write(`BASLUS-0${String(slot).padStart(4, '0')}`, frame + 10, 'latin1')
    card[frame + 127] = frameChecksum(card, slot)
    // The save's block: a title frame, then bytes that differ for every save.
    const block = slot * BLOCK_BYTES
    card.write('SC', block, 'latin1')
    card.fill(slot, block + FRAME_BYTES, block + BLOCK_BYTES)
  }
  return card
}

describe('PlayStation card repair on a card with 15 saves', () => {
  it('changes only the wrong check bytes; every save and every other byte is identical afterwards', () => {
    const card = madeCard()
    // Slot 3's directory check byte is wrong; the header's check byte is wrong too.
    card[3 * FRAME_BYTES + 127]! ^= 0x5a
    card[127]! ^= 0x33
    const before = Buffer.from(card)
    const report = inspectCard(card)
    expect(report.fixes.map((f) => f.frame).sort((a, b) => a - b)).toEqual([0, 3])

    const { bytes, fixed } = repairCard(card)
    expect(fixed).toHaveLength(2)
    expect(bytes.length).toBe(CARD_BYTES)

    const changed: number[] = []
    for (let i = 0; i < CARD_BYTES; i++) if (bytes[i] !== before[i]) changed.push(i)
    expect(changed).toEqual([127, 3 * FRAME_BYTES + 127])

    for (let slot = 1; slot <= 15; slot++) {
      const start = slot * BLOCK_BYTES
      expect(bytes.subarray(start, start + BLOCK_BYTES).equals(before.subarray(start, start + BLOCK_BYTES))).toBe(true)
    }
    expect(inspectCard(bytes).saves).toHaveLength(15)
  })
})
