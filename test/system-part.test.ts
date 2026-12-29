import { describe, expect, it } from 'vitest'
import type { ByteSource } from '../src/core/exfat-check'
import {
  SystemPartError,
  parseMbr,
  partUuid,
  planTarget,
  readCardTable,
  type SystemPartReason
} from '../src/core/system-part'

const MB = 1024 * 1024
/** The owner's first real case. */
const OLD_CARD_BYTES = 57671680000
const NEW_CARD_BYTES = 125074145280
const GAMES_START = 13983744
const SYSTEM_BYTES = 7159676928

interface Slot {
  type: number
  start: number
  count: number
  boot?: boolean
}

/** A first sector with boot code of a fixed pattern, the given signature, the given slots and a disk signature. */
function makeSector0(signature: number, slots: Array<Slot | null>, sig = 0x5a3c9e21): Uint8Array {
  const s = new Uint8Array(512)
  for (let i = 0; i < 440; i++) s[i] = (i * 37 + 11) & 0xff
  s[440] = sig & 0xff
  s[441] = (sig >>> 8) & 0xff
  s[442] = (sig >>> 16) & 0xff
  s[443] = (sig >>> 24) & 0xff
  for (let i = 0; i < 4; i++) {
    const slot = slots[i]
    if (!slot) continue
    const at = 446 + i * 16
    s[at] = slot.boot ? 0x80 : 0
    s[at + 1] = 0x01
    s[at + 2] = 0x01
    s[at + 3] = 0x00
    s[at + 4] = slot.type
    s[at + 5] = 0xfe
    s[at + 6] = 0xff
    s[at + 7] = 0xff
    const put = (v: number, o: number) => {
      s[o] = v & 0xff
      s[o + 1] = (v >>> 8) & 0xff
      s[o + 2] = (v >>> 16) & 0xff
      s[o + 3] = (v >>> 24) & 0xff
    }
    put(slot.start, at + 8)
    put(slot.count, at + 12)
  }
  s[510] = signature & 0xff
  s[511] = signature >>> 8
  return s
}

/** The stock layout: FAT boot (slot 1), Linux root (slot 2), exFAT games (slot 3, last). */
function stockSector0(boot = true): Uint8Array {
  return makeSector0(0xaa55, [
    { type: 0x0c, start: 8192, count: 1024 * 1024 / 512 * 8, boot },
    { type: 0x83, start: 8192 + 16384, count: 2 * 1024 * 1024 * 1024 / 512 },
    { type: 0x07, start: GAMES_START, count: OLD_CARD_BYTES / 512 - GAMES_START }
  ])
}

function sourceOf(bytes: Uint8Array, size = bytes.length): ByteSource {
  return {
    size,
    async read(offset, length) {
      if (offset < 0 || length < 0 || offset + length > bytes.length) throw new Error('short')
      return bytes.slice(offset, offset + length)
    }
  }
}

function reasonOf(fn: () => unknown): SystemPartReason | 'none' {
  try {
    fn()
    return 'none'
  } catch (e) {
    if (e instanceof SystemPartError) return e.reason
    throw e
  }
}

describe('the owner\'s first real case', () => {
  it('reads the system part as the bytes before the games partition, 7,159,676,928 of them', () => {
    const table = parseMbr(stockSector0(), OLD_CARD_BYTES)
    expect(table.games.startSector).toBe(GAMES_START)
    expect(table.systemBytes).toBe(SYSTEM_BYTES)
    expect(table.games.kind).toBe('exfat')
    expect(table.gamesEndBytes).toBe(OLD_CARD_BYTES)
  })

  it('plans the new table: same start, type 7, end on a whole MB, 125 GB card', () => {
    const plan = planTarget(parseMbr(stockSector0(), OLD_CARD_BYTES), NEW_CARD_BYTES)
    const endSectors = NEW_CARD_BYTES / 512
    expect(plan.gamesStartSector).toBe(GAMES_START)
    expect(plan.gamesSectorCount).toBe(endSectors - GAMES_START)
    expect(plan.gamesStartSector + plan.gamesSectorCount).toBe(endSectors)
    expect(plan.gamesBytes % MB).toBe(0)
    expect(plan.entries.find((e) => e.index === 3)?.type).toBe(0x07)
  })

  it('keeps the disk signature, so PARTUUIDs stay the same', () => {
    const old = parseMbr(stockSector0(), OLD_CARD_BYTES)
    const plan = planTarget(old, NEW_CARD_BYTES)
    const sector = plan.sector0
    const sig = sector[440]! | (sector[441]! << 8) | (sector[442]! << 16) | (sector[443]! << 24)
    expect(sig >>> 0).toBe(0x5a3c9e21)
    // The root partition is found by PARTUUID = signature-02, so the same name must still resolve.
    expect(partUuid(plan.diskSignature, 2)).toBe(partUuid(old.diskSignature, 2))
    expect(partUuid(plan.diskSignature, 2)).toBe('5a3c9e21-02')
  })

  it('keeps boot code, the boot flag and the other slots byte for byte', () => {
    const old = stockSector0(true)
    const plan = planTarget(parseMbr(old, OLD_CARD_BYTES), NEW_CARD_BYTES)
    // Boot code, all of the first 446 bytes, is the same as on the old card.
    expect(plan.sector0.subarray(0, 440)).toEqual(old.subarray(0, 440))
    // Slots 1 and 2 are untouched.
    expect(plan.sector0.subarray(446, 446 + 32)).toEqual(old.subarray(446, 446 + 32))
    // The boot flag on slot 3 is kept.
    expect(plan.sector0[446 + 32]).toBe(0x00)
    const bootOld = stockSector0(true)
    bootOld[446 + 32] = 0x80
    const bootPlan = planTarget(parseMbr(bootOld, OLD_CARD_BYTES), NEW_CARD_BYTES)
    expect(bootPlan.sector0[446 + 32]).toBe(0x80)
    expect(plan.sector0[510]).toBe(0x55)
    expect(plan.sector0[511]).toBe(0xaa)
  })

  it('ends the games partition on a whole MB even when the card size is not', () => {
    const odd = NEW_CARD_BYTES + 512 * 1000
    const plan = planTarget(parseMbr(stockSector0(), OLD_CARD_BYTES), odd)
    expect((plan.gamesStartSector + plan.gamesSectorCount) * 512 % MB).toBe(0)
    expect((plan.gamesStartSector + plan.gamesSectorCount) * 512).toBeLessThanOrEqual(odd)
  })

  it('the new table reads back as the same layout with the bigger games partition', () => {
    const plan = planTarget(parseMbr(stockSector0(), OLD_CARD_BYTES), NEW_CARD_BYTES)
    const again = parseMbr(plan.sector0, NEW_CARD_BYTES)
    expect(again.games.sectorCount).toBe(plan.gamesSectorCount)
    expect(again.systemBytes).toBe(SYSTEM_BYTES)
  })
})

describe('refusals with typed reasons', () => {
  it('not an MBR: signature missing', () => {
    const s = stockSector0()
    s[510] = 0
    expect(reasonOf(() => parseMbr(s, OLD_CARD_BYTES))).toBe('not-mbr')
  })

  it('GPT: a protective slot or an EFI PART header', async () => {
    const protective = makeSector0(0xaa55, [{ type: 0xee, start: 1, count: 1000 }])
    expect(reasonOf(() => parseMbr(protective, OLD_CARD_BYTES))).toBe('gpt')
    const gptHeader = new Uint8Array(1024)
    gptHeader.set(stockSector0(), 0)
    gptHeader.set(new TextEncoder().encode('EFI PART'), 512)
    await expect(readCardTable(sourceOf(gptHeader, OLD_CARD_BYTES))).rejects.toMatchObject({ reason: 'gpt' })
  })

  it('logical partitions: an extended slot', () => {
    const s = makeSector0(0xaa55, [
      { type: 0x0c, start: 8192, count: 100000 },
      { type: 0x0f, start: 200000, count: 100000 },
      { type: 0x07, start: 400000, count: 100000 }
    ])
    expect(reasonOf(() => parseMbr(s, OLD_CARD_BYTES))).toBe('logical')
  })

  it('games not last: a second exFAT partition sits before the games one', () => {
    const s = makeSector0(0xaa55, [
      { type: 0x07, start: 8192, count: 100000 },
      { type: 0x83, start: 200000, count: 100000 },
      { type: 0x0c, start: 400000, count: 100000 }
    ])
    expect(reasonOf(() => parseMbr(s, OLD_CARD_BYTES))).toBe('games-not-last')
  })

  it('no games partition: the last one is Linux', () => {
    const s = makeSector0(0xaa55, [
      { type: 0x0c, start: 8192, count: 100000 },
      { type: 0x83, start: 200000, count: 100000 }
    ])
    expect(reasonOf(() => parseMbr(s, OLD_CARD_BYTES))).toBe('no-games')
  })

  it('an unknown partition type is refused, not guessed', () => {
    const s = makeSector0(0xaa55, [
      { type: 0xa5, start: 8192, count: 100000 },
      { type: 0x07, start: 200000, count: 100000 }
    ])
    expect(reasonOf(() => parseMbr(s, OLD_CARD_BYTES))).toBe('unknown-type')
  })

  it('overlapping partitions', () => {
    const s = makeSector0(0xaa55, [
      { type: 0x0c, start: 8192, count: 100000 },
      { type: 0x83, start: 50000, count: 100000 },
      { type: 0x07, start: 400000, count: 100000 }
    ])
    expect(reasonOf(() => parseMbr(s, OLD_CARD_BYTES))).toBe('overlap')
  })

  it('a strange table: an empty slot that is not all zero', () => {
    const s = stockSector0()
    s[446 + 3 * 16 + 8] = 5
    expect(reasonOf(() => parseMbr(s, OLD_CARD_BYTES))).toBe('strange-table')
  })

  it('an unfinished image: shorter than the games partition end', () => {
    expect(reasonOf(() => parseMbr(stockSector0(), OLD_CARD_BYTES - 512))).toBe('unfinished')
  })

  it('target too small: must hold the system part and 1 GB more', () => {
    const table = parseMbr(stockSector0(), OLD_CARD_BYTES)
    expect(reasonOf(() => planTarget(table, SYSTEM_BYTES + 1024 ** 3 - 512))).toBe('target-too-small')
    expect(reasonOf(() => planTarget(table, SYSTEM_BYTES + 1024 ** 3 + 512 * 2048))).toBe('none')
  })

  it('target too big: more than 2 TB', () => {
    const table = parseMbr(stockSector0(), OLD_CARD_BYTES)
    expect(reasonOf(() => planTarget(table, 2 * 1024 ** 4 + 512))).toBe('target-too-big')
    expect(reasonOf(() => planTarget(table, 2 * 1024 ** 4))).toBe('none')
  })

  it('a target size that is not whole sectors is refused', () => {
    const table = parseMbr(stockSector0(), OLD_CARD_BYTES)
    expect(reasonOf(() => planTarget(table, NEW_CARD_BYTES + 1))).toBe('bad-target')
  })

  it('an unreadable card: the reads throw, the reason says so', async () => {
    const broken: ByteSource = {
      size: OLD_CARD_BYTES,
      async read() {
        throw new Error('device gone')
      }
    }
    await expect(readCardTable(broken)).rejects.toMatchObject({ reason: 'unreadable' })
  })

  it('reads a good table through a source', async () => {
    const image = new Uint8Array(4096)
    image.set(stockSector0(), 0)
    const table = await readCardTable(sourceOf(image, OLD_CARD_BYTES))
    expect(table.games.startSector).toBe(GAMES_START)
  })
})
