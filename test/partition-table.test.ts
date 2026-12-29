import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readPartitionTable, type SectorReader, SECTOR, type TableOutcome } from '../src/core/partition-table'
import {
  BASIC_DATA,
  EFI_SYSTEM,
  LINUX_FS,
  MB,
  fileReader,
  gptImage,
  hashFile,
  mbrImage,
  writeCard
} from './partition-disk'

let dir: string

beforeAll(async () => {
  // Pretend cards live in the system temporary folder only. Nothing else is touched.
  dir = await mkdtemp(join(await realpath(tmpdir()), 'rk3326-partition-table-'))
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function readCard(name: string, image: Buffer, bytes = image.length) {
  const path = await writeCard(dir, name, image)
  return readPartitionTable(fileReader(path), bytes)
}

function parsed(outcome: TableOutcome) {
  if (outcome.status !== 'parsed') throw new Error(`expected parsed, got ${outcome.status}`)
  return outcome
}

describe('MBR tables', () => {
  const CARD = 16 * MB

  it('reads starts, sizes and types as the table lists them', async () => {
    const image = mbrImage(CARD, [
      { type: 0x0c, start: 2048, count: 8192 },
      { type: 0x83, start: 10240, count: 20000 }
    ])
    const { outcome } = await readCard('mbr-two.img', image)
    const p = parsed(outcome)
    expect(p.kind).toBe('mbr')
    expect(p.partitions).toEqual([
      { number: 1, startSector: 2048, sectorCount: 8192, type: '0x0c', typeName: 'FAT32 (LBA)', label: '' },
      { number: 2, startSector: 10240, sectorCount: 20000, type: '0x83', typeName: 'Linux file system', label: '' }
    ])
    expect(p.notes.join(' ')).toMatch(/Labels are not stored in MBR/)
  })

  it('refuses an entry that runs past the end of the card', async () => {
    const image = mbrImage(CARD, [{ type: 0x0c, start: 2048, count: 40000 }])
    const { outcome } = await readCard('mbr-past-end.img', image)
    expect(outcome.status).toBe('could-not-parse')
  })

  it('refuses an entry that starts at sector 0', async () => {
    const image = mbrImage(CARD, [{ type: 0x0c, start: 0, count: 100 }])
    const { outcome } = await readCard('mbr-start-zero.img', image)
    expect(outcome.status).toBe('could-not-parse')
  })

  it('gives "could not parse" for a sector with no table signature, and keeps the raw bytes', async () => {
    const image = Buffer.alloc(CARD, 0x5a)
    const { outcome, head, tail } = await readCard('no-signature.img', image)
    expect(outcome.status).toBe('could-not-parse')
    expect(head?.length).toBe(34 * SECTOR)
    expect(tail?.length).toBe(34 * SECTOR)
    expect(head?.[0]).toBe(0x5a)
  })

  it('reports an empty start as empty, not as a table', async () => {
    const { outcome } = await readCard('all-zero.img', Buffer.alloc(CARD))
    expect(outcome.status).toBe('empty')
  })
})

describe('GPT tables', () => {
  const CARD = 16 * MB
  const parts = [
    { type: EFI_SYSTEM, first: 2048, last: 4095, name: 'BOOT' },
    { type: LINUX_FS, first: 4096, last: 20479, name: 'ROOT' },
    { type: BASIC_DATA, first: 20480, last: 30719, name: 'GAMES' }
  ]

  it('reads names, types and sectors with checksums checked', async () => {
    const { outcome } = await readCard('gpt-three.img', gptImage(CARD, parts))
    const p = parsed(outcome)
    expect(p.kind).toBe('gpt')
    expect(p.partitions.map((x) => [x.startSector, x.sectorCount, x.typeName, x.label])).toEqual([
      [2048, 2048, 'EFI System', 'BOOT'],
      [4096, 16384, 'Linux file system', 'ROOT'],
      [20480, 10240, 'Windows / FAT / exFAT data', 'GAMES']
    ])
    expect(p.partitions[0]!.type).toBe(EFI_SYSTEM)
    expect(p.notes.join(' ')).toMatch(/backup GPT header at the end of the card was found/)
  })

  it('makes a name from the card safe: control characters are removed', async () => {
    const image = gptImage(CARD, [{ type: LINUX_FS, first: 2048, last: 4095, name: 'ev\u0007il\u001b' }])
    const { outcome } = await readCard('gpt-control.img', image)
    expect(parsed(outcome).partitions[0]!.label).toBe('evil')
  })

  it('shows an unknown type as unknown, with its GUID kept', async () => {
    const unknown = '12345678-9abc-4def-8000-112233445566'
    const { outcome } = await readCard('gpt-unknown.img', gptImage(CARD, [{ type: unknown, first: 2048, last: 4095, name: 'X' }]))
    const part = parsed(outcome).partitions[0]!
    expect(part.typeName).toBe('unknown type')
    expect(part.type).toBe(unknown)
  })

  it('refuses a header whose checksum does not match, and keeps the raw bytes', async () => {
    const { outcome, head, tail } = await readCard('gpt-bad-header.img', gptImage(CARD, parts, { damage: 'header-crc' }))
    expect(outcome.status).toBe('could-not-parse')
    if (outcome.status === 'could-not-parse') expect(outcome.reason).toMatch(/checksum/)
    expect(head).not.toBeNull()
    expect(tail).not.toBeNull()
  })

  it('refuses a partition list whose checksum does not match', async () => {
    const { outcome } = await readCard('gpt-bad-entries.img', gptImage(CARD, parts, { damage: 'entries-crc' }))
    expect(outcome.status).toBe('could-not-parse')
  })

  it('refuses a damaged signature at sector 1', async () => {
    const { outcome } = await readCard('gpt-no-sig.img', gptImage(CARD, parts, { damage: 'signature' }))
    expect(outcome.status).toBe('could-not-parse')
  })

  it('refuses a partition outside the usable sectors', async () => {
    const { outcome } = await readCard('gpt-outside.img', gptImage(CARD, [{ type: LINUX_FS, first: 2048, last: 99_999_999, name: 'far' }]))
    expect(outcome.status).toBe('could-not-parse')
  })
})

describe('reading problems are never shown as a good result', () => {
  const CARD = 16 * MB

  it('a failed read of the first sectors is read-failed, not empty', async () => {
    const reader: SectorReader = async () => {
      throw Object.assign(new Error('I/O error'), { code: 'EIO' })
    }
    const result = await readPartitionTable(reader, CARD)
    expect(result.outcome.status).toBe('read-failed')
    expect(result.head).toBeNull()
  })

  it('a failed read of the last sectors is read-failed, even when the first sectors are fine', async () => {
    const image = mbrImage(CARD, [{ type: 0x0c, start: 2048, count: 100 }])
    const path = await writeCard(dir, 'tail-fails.img', image)
    const base = fileReader(path)
    const reader: SectorReader = async (position, length) => {
      if (position > 0) throw new Error('bad sector')
      return base(position, length)
    }
    const result = await readPartitionTable(reader, CARD)
    expect(result.outcome.status).toBe('read-failed')
    expect(result.head).not.toBeNull()
    expect(result.tail).toBeNull()
  })

  it('a short read is read-failed, not a table', async () => {
    const image = mbrImage(CARD, [{ type: 0x0c, start: 2048, count: 100 }])
    const base = fileReader(await writeCard(dir, 'short.img', image))
    const reader: SectorReader = async (position, length) => (await base(position, length)).subarray(0, 100)
    const result = await readPartitionTable(reader, CARD)
    expect(result.outcome.status).toBe('read-failed')
  })

  it('a card too small for a table is read-failed', async () => {
    const result = await readPartitionTable(async () => Buffer.alloc(512), 512)
    expect(result.outcome.status).toBe('read-failed')
  })
})

describe('reading never changes the card', () => {
  it('leaves the file byte-for-byte the same', async () => {
    const image = gptImage(16 * MB, [{ type: LINUX_FS, first: 2048, last: 4095, name: 'ROOT' }])
    const path = await writeCard(dir, 'unchanged.img', image)
    const before = await hashFile(path)
    await readPartitionTable(fileReader(path), image.length)
    await readPartitionTable(fileReader(path), image.length)
    expect(await hashFile(path)).toBe(before)
  })
})
