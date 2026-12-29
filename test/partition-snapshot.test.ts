import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readPartitionTable, type SectorReader } from '../src/core/partition-table'
import {
  decodeSnapshot,
  encodeSnapshot,
  rawOf,
  safeNamePart,
  saveSnapshot,
  snapshotText,
  type SnapshotInput
} from '../src/core/partition-snapshot'
import { LINUX_FS, MB, EFI_SYSTEM, fileReader, gptImage, hashFile, mbrImage, writeCard } from './partition-disk'

let root: string
let card: string
const CARD_BYTES = 16 * MB
const WHEN = new Date('2026-12-28T10:15:30Z')

beforeAll(async () => {
  // Everything lives under the system temporary folder. The pretend card is a plain file.
  root = await mkdtemp(join(await realpath(tmpdir()), 'rk3326-snapshot-'))
  card = await writeCard(
    root,
    'pretend-card.img',
    gptImage(CARD_BYTES, [
      { type: EFI_SYSTEM, first: 2048, last: 4095, name: 'BOOT' },
      { type: LINUX_FS, first: 4096, last: 20479, name: 'ROOT' }
    ])
  )
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

async function inputFor(path: string, name = 'Pretend card', when = WHEN): Promise<SnapshotInput> {
  const result = await readPartitionTable(fileReader(path), CARD_BYTES)
  return { cardName: name, cardBytes: CARD_BYTES, takenAt: when, result }
}

function vaultWith(name: string): string {
  return join(root, name)
}

describe('the readable part', () => {
  it('lists each partition with its start, size, type, label and file system note', async () => {
    const text = snapshotText(await inputFor(card))
    expect(text).toMatch(/Table: GPT/)
    expect(text).toMatch(/1\. start sector 2048, 2048 sectors/)
    expect(text).toMatch(/start byte 1048576, size 1048576 bytes/)
    expect(text).toMatch(/name: ROOT/)
    expect(text).toMatch(/file system: not stored in the table/)
    expect(text).toMatch(/not a backup of the files/)
  })

  it('says a damaged table could not be parsed, and that the raw sectors are kept', async () => {
    const bad = await writeCard(root, 'damaged.img', gptImage(CARD_BYTES, [], { damage: 'header-crc' }))
    const text = snapshotText(await inputFor(bad, 'Damaged'))
    expect(text).toMatch(/Table: could not parse/)
    expect(text).toMatch(/Raw first sectors saved: 17408 bytes/)
  })

  it('says a failed read is incomplete, never "none" or "fine"', async () => {
    const reader: SectorReader = async () => {
      throw new Error('I/O error')
    }
    const result = await readPartitionTable(reader, CARD_BYTES)
    const text = snapshotText({ cardName: 'Gone', cardBytes: CARD_BYTES, takenAt: WHEN, result })
    expect(text).toMatch(/Table: could not be read/)
    expect(text).toMatch(/incomplete/)
    expect(text).not.toMatch(/Table: none found/)
  })

  it('says an all-zero start has no table', async () => {
    const blank = await writeCard(root, 'blank.img', Buffer.alloc(CARD_BYTES))
    expect(snapshotText(await inputFor(blank, 'Blank'))).toMatch(/Table: none found/)
  })
})

describe('the file', () => {
  it('encodes the text and raw bytes, and decodes them back exactly', async () => {
    const input = await inputFor(card)
    const text = snapshotText(input)
    const raw = rawOf(input.result)
    const decoded = decodeSnapshot(encodeSnapshot(text, raw))
    expect(decoded.text).toBe(text)
    expect(decoded.raw.equals(raw)).toBe(true)
    expect(raw.length).toBe(68 * 512)
  })

  it('refuses a file that is not a snapshot, or is cut short', () => {
    expect(() => decodeSnapshot(Buffer.from('hello world, not a snapshot'))).toThrow(/not a partition snapshot/)
    const whole = encodeSnapshot('abc', Buffer.alloc(4))
    expect(() => decodeSnapshot(whole.subarray(0, 25))).toThrow(/cut short/)
  })

  it('saves into the vault, reads back the same bytes, and leaves no temporary file', async () => {
    const vault = vaultWith('save-one')
    const input = await inputFor(card, 'Pretend card')
    const saved = await saveSnapshot(vault, input)
    expect(saved.ok).toBe(true)
    if (!saved.ok) return
    const file = await readFile(saved.path)
    expect(decodeSnapshot(file).raw.equals(rawOf(input.result))).toBe(true)
    expect(saved.path.endsWith('.partition-snapshot')).toBe(true)
    expect(await readdir(vault)).toEqual([saved.path.split(/[\\/]/).pop()])
  })

  it('never replaces an older snapshot: the same time and name get a new file', async () => {
    const vault = vaultWith('no-replace')
    const first = await saveSnapshot(vault, await inputFor(card))
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const before = await hashFile(first.path)
    const second = await saveSnapshot(vault, await inputFor(card))
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.path).not.toBe(first.path)
    expect(await hashFile(first.path)).toBe(before)
    expect((await readdir(vault)).length).toBe(2)
  })

  it('a folder name that Windows refuses is made safe', () => {
    expect(safeNamePart('a:b/c*d?')).toBe('a_b_c_d_')
    expect(safeNamePart('CON')).toBe('card CON')
    expect(safeNamePart('...')).toBe('card')
    expect(safeNamePart('x'.repeat(200)).length).toBe(40)
  })

  it('changes nothing on the card when saving', async () => {
    const before = await hashFile(card)
    await saveSnapshot(vaultWith('card-check'), await inputFor(card))
    expect(await hashFile(card)).toBe(before)
  })

  it('refuses a backups folder that is a link, and writes nothing', async () => {
    const target = join(root, 'real-folder')
    await mkdir(target)
    const link = join(root, 'link-vault')
    try {
      await symlink(target, link, 'dir')
    } catch {
      // Links may need rights on some systems. The rest of the file is still tested.
      return
    }
    const result = await saveSnapshot(link, await inputFor(card))
    expect(result.ok).toBe(false)
    expect(await readdir(target)).toEqual([])
  })

  it('an unrecognised MBR card still saves its raw bytes', async () => {
    const mbr = await writeCard(root, 'mbr-card.img', mbrImage(CARD_BYTES, [{ type: 0x0c, start: 2048, count: 8192 }]))
    const vault = vaultWith('mbr')
    const saved = await saveSnapshot(vault, await inputFor(mbr, 'MBR card'))
    expect(saved.ok).toBe(true)
    if (!saved.ok) return
    const decoded = decodeSnapshot(await readFile(saved.path))
    expect(decoded.text).toMatch(/Table: MBR/)
    expect(decoded.raw.length).toBe(68 * 512)
  })
})
