import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { COULDNT_READ_ACTION, mapOfImage, mapOfSystemList, mapOfTable, roleOf, type PartitionMap } from '../src/core/partition-map'
import { cleanLabel, readPartitionTable, SECTOR, type TableOutcome } from '../src/core/partition-table'
import type { Drive } from '../src/core/types'
import { BASIC_DATA, EFI_SYSTEM, LINUX_FS, MB, fileReader, gptImage, hashFile, mbrImage } from './partition-disk'

// Pretend cards live only in the system temporary folder. Paths are plain strings with "/", never joined.
let dir: string
beforeAll(async () => {
  dir = await mkdtemp(`${await realpath(tmpdir())}/rk3326-partition-map-`)
})
afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

const CARD = 128 * MB

/** Writes a pretend card file and reads its table the same way the app does. */
async function tableOf(name: string, image: Buffer): Promise<TableOutcome> {
  const path = `${dir}/${name}`
  await writeFile(path, image)
  return (await readPartitionTable(fileReader(path), image.length)).outcome
}

function mapped(map: PartitionMap) {
  if (map.status !== 'map') throw new Error(`expected a map, got: ${map.reason}`)
  return map
}

/** Every "couldn't read" line must never call the card empty. */
function assertNotEmptyWording(map: PartitionMap) {
  if (map.status === 'couldnt-read') expect(map.reason.toLowerCase()).not.toMatch(/\bempty\b/)
}

// A 128 MB pretend card: 4 MB before the first part, 32 MB start-up, 64 MB system, 20 MB games, 8 MB unused at the end.
const STD_PARTS = [
  { type: EFI_SYSTEM, first: 8192, last: 8192 + 65535, name: 'BOOT' },
  { type: LINUX_FS, first: 73728, last: 73728 + 131071, name: 'rootfs' },
  { type: BASIC_DATA, first: 204800, last: 204800 + 40959, name: 'EASYROMS' }
]

describe('map of a card copy, from its partition table', () => {
  it('draws the parts in order with exact starts and sizes, and the gaps between them', async () => {
    const outcome = await tableOf('std.img', gptImage(CARD, STD_PARTS))
    const map = mapped(mapOfTable(outcome, CARD))
    expect(map.source).toBe('card-copy')
    expect(map.offsetsKnown).toBe(true)
    const parts = map.items.filter((i) => i.kind === 'part')
    expect(parts.map((p) => (p.kind === 'part' ? p.label : ''))).toEqual(['BOOT', 'rootfs', 'EASYROMS'])
    expect(parts[0]).toMatchObject({ startByte: 8192 * SECTOR, sizeBytes: 65536 * SECTOR, role: 'start-up' })
    expect(parts[2]).toMatchObject({ role: 'games' })
    expect(parts[1]).toMatchObject({ role: 'system' })
    const gaps = map.items.filter((i) => i.kind === 'gap')
    // The parts touch each other, so only the space before the first and after the last part is a gap.
    expect(gaps.map((g) => g.name)).toEqual(['Before the first part', 'Unused space at the end'])
    expect(gaps[1]).toMatchObject({ sizeBytes: 16384 * SECTOR })
  })

  it('covers the whole card: parts plus gaps add up to the card size', async () => {
    const map = mapped(mapOfTable(await tableOf('sum.img', gptImage(CARD, STD_PARTS)), CARD))
    expect(map.items.reduce((sum, i) => sum + i.sizeBytes, 0)).toBe(CARD - (CARD % SECTOR))
  })

  it('names the unused space at the end and says dArkOS uses it at its first start', async () => {
    const map = mapped(mapOfTable(await tableOf('end.img', gptImage(CARD, STD_PARTS)), CARD))
    const end = map.items[map.items.length - 1]!
    expect(end).toMatchObject({ kind: 'gap', name: 'Unused space at the end' })
    expect(end.kind === 'gap' && end.note).toMatch(/dArkOS uses this space by itself at its first start/)
  })

  it('shows a tiny part at its exact size (512 bytes), so the drawing can give it a visible width', async () => {
    const parts = [...STD_PARTS, { type: BASIC_DATA, first: 250_000, last: 250_000, name: 'tiny' }]
    const map = mapped(mapOfTable(await tableOf('tiny.img', gptImage(CARD, parts)), CARD))
    const tiny = map.items.find((i) => i.kind === 'part' && i.label === 'tiny')
    expect(tiny).toMatchObject({ sizeBytes: SECTOR })
  })

  it('draws the space before a first part that starts right after the table, and names it', async () => {
    const map = mapped(mapOfTable(await tableOf('start.img', gptImage(CARD, [{ type: BASIC_DATA, first: 34, last: 40, name: 'x' }])), CARD))
    expect(map.items[0]).toMatchObject({ kind: 'gap', name: 'Before the first part', sizeBytes: 34 * SECTOR })
    expect(map.items[1]).toMatchObject({ kind: 'part', startByte: 34 * SECTOR })
  })

  it('reports a damaged table as "couldn\'t read it", never as empty', async () => {
    const outcome = await tableOf('bad-crc.img', gptImage(CARD, STD_PARTS, { damage: 'header-crc' }))
    const map = mapOfTable(outcome, CARD)
    expect(map.status).toBe('couldnt-read')
    expect(map.status === 'couldnt-read' && map.reason).toMatch(/damaged/)
    assertNotEmptyWording(map)
  })

  it('reports an all-zero start as "couldn\'t read it", not as an empty card', async () => {
    const map = mapOfTable(await tableOf('zeros.img', Buffer.alloc(CARD)), CARD)
    expect(map.status).toBe('couldnt-read')
    assertNotEmptyWording(map)
  })

  it('reports two overlapping parts as "couldn\'t read it"', async () => {
    const image = mbrImage(CARD, [
      { type: 0x0c, start: 8192, count: 100_000 },
      { type: 0x83, start: 50_000, count: 100_000 }
    ])
    const map = mapOfTable(await tableOf('overlap.img', image), CARD)
    expect(map.status === 'couldnt-read' && map.reason).toMatch(/overlap/)
  })

  it('reports a read that fails as "couldn\'t read it"', async () => {
    const failing = async () => {
      throw new Error('disk went away')
    }
    const { outcome } = await readPartitionTable(failing, CARD)
    const map = mapOfTable(outcome, CARD)
    expect(map.status === 'couldnt-read' && map.reason).toMatch(/could not be read/)
    assertNotEmptyWording(map)
  })

  it('cleans control characters out of a name from the card, and caps its length', async () => {
    // The fixture writes a name into a 72-byte field, so the name stays short here.
    const name = 'evil\u0007\u001b[2Jname'
    const map = mapped(mapOfTable(await tableOf('names.img', gptImage(CARD, [{ type: BASIC_DATA, first: 8192, last: 8200, name }])), CARD))
    const part = map.items.find((i) => i.kind === 'part')!
    expect(part.kind === 'part' && part.label).toBe('evil[2Jname')
    expect(cleanLabel('x'.repeat(300)).length).toBe(72)
  })
})

describe('map of a card in the reader, from what the computer lists', () => {
  function drive(partitions: Drive['partitions'], size: number | null = CARD, id = '/dev/sdz'): Drive {
    return { id, name: 'SD card', size, bus: 'usb', removable: true, system: false, partitions }
  }

  it('lists the parts in the computer\u2019s order with sizes, and says gaps can\u2019t be seen', () => {
    const map = mapped(
      mapOfSystemList(
        drive([
          { label: 'BOOT', filesystem: 'vfat', size: 16 * MB, mountPath: null, device: '/dev/sdz1' },
          { label: 'rootfs', filesystem: 'ext4', size: 24 * MB, mountPath: null, device: '/dev/sdz2' },
          { label: 'EASYROMS', filesystem: 'exfat', size: 20 * MB, mountPath: null, device: '/dev/sdz3' }
        ])
      )
    )
    expect(map.offsetsKnown).toBe(false)
    expect(map.items.every((i) => i.kind !== 'part' || i.startByte === null)).toBe(true)
    expect(map.notes.join(' ')).toMatch(/Gaps between them can\u2019t be seen/)
  })

  it('shows the space no listed part covers as one unplaced block, never as a placed gap', () => {
    const map = mapped(mapOfSystemList(drive([{ label: 'EASYROMS', filesystem: 'exfat', size: 20 * MB, mountPath: null }])))
    const last = map.items[map.items.length - 1]!
    expect(last).toMatchObject({ kind: 'gap', name: 'Not in any listed part', startByte: null })
    expect(last.kind === 'gap' && last.note).toMatch(/Where it sits can\u2019t be seen/)
  })

  it('says "couldn\u2019t read it" when the computer lists no parts, or lists the card as its own only part', () => {
    expect(mapOfSystemList(drive([]))).toMatchObject({ status: 'couldnt-read' })
    const itself = mapOfSystemList(drive([{ label: null, filesystem: null, size: CARD, mountPath: null, device: '/dev/sdz' }]))
    expect(itself.status).toBe('couldnt-read')
    assertNotEmptyWording(itself)
  })

  it('says "couldn\u2019t read it" when a part has no size, and never draws it', () => {
    const map = mapOfSystemList(drive([{ label: 'BOOT', filesystem: 'vfat', size: null, mountPath: null }]))
    expect(map.status === 'couldnt-read' && map.reason).toMatch(/how big one of the parts/)
  })

  it('says "couldn\u2019t read it" when the parts add up to more than the card', () => {
    const map = mapOfSystemList(drive([{ label: 'BOOT', filesystem: 'vfat', size: CARD, mountPath: null }, { label: 'x', filesystem: 'ext4', size: MB, mountPath: null }]))
    expect(map.status).toBe('couldnt-read')
  })

  it('says "couldn\u2019t read it" when the computer did not say how big the card is', () => {
    const map = mapOfSystemList(drive([{ label: 'BOOT', filesystem: 'vfat', size: MB, mountPath: null }], null))
    expect(map.status).toBe('couldnt-read')
  })
})

describe('roles: only BOOT, EASYROMS and a Linux format say what a part is for', () => {
  it('reads the label and the format, and guesses nothing else', () => {
    expect(roleOf('BOOT', 'FAT32').role).toBe('start-up')
    expect(roleOf('boot', '').role).toBe('start-up')
    expect(roleOf('EASYROMS', 'exFAT').role).toBe('games')
    expect(roleOf('', 'ext4').role).toBe('system')
    expect(roleOf('', 'Linux file system').role).toBe('system')
    // An unnamed exFAT part is not called games: the format alone is not enough.
    expect(roleOf('', 'exFAT').role).toBe('unknown')
    expect(roleOf('', 'exFAT').roleText).toMatch(/Couldn\u2019t tell/)
  })
})

describe('map of a card copy file', () => {
  it('reads a copy and leaves the file byte-for-byte the same', async () => {
    const path = `${dir}/copy-same.img`
    await writeFile(path, gptImage(CARD, STD_PARTS))
    const before = await hashFile(path)
    const map = mapped(await mapOfImage(path))
    expect(map.items.filter((i) => i.kind === 'part')).toHaveLength(3)
    expect(await hashFile(path)).toBe(before)
  })

  it('says "couldn\u2019t read it" for a missing file, and for a folder', async () => {
    expect((await mapOfImage(`${dir}/not-there.img`)).status).toBe('couldnt-read')
    await mkdir(`${dir}/a-folder.img`, { recursive: true })
    expect((await mapOfImage(`${dir}/a-folder.img`)).status).toBe('couldnt-read')
  })

  it('says "couldn\u2019t read it" for a damaged copy, and leaves it unchanged', async () => {
    const path = `${dir}/copy-bad.img`
    await writeFile(path, gptImage(CARD, STD_PARTS, { damage: 'entries-crc' }))
    const before = await readFile(path)
    const map = await mapOfImage(path)
    expect(map.status).toBe('couldnt-read')
    assertNotEmptyWording(map)
    expect((await readFile(path)).equals(before)).toBe(true)
  })

  it('works on a copy with an MBR table too', async () => {
    const path = `${dir}/copy-mbr.img`
    await writeFile(path, mbrImage(CARD, [{ type: 0x0c, start: 8192, count: 100_000 }]))
    const map = mapped(await mapOfImage(path))
    expect(map.items.find((i) => i.kind === 'part')).toMatchObject({ name: 'Part 1', format: 'FAT32 (LBA)' })
  })
})

describe('what to do after "couldn\'t read it"', () => {
  it('gives every couldn\'t-read reason the one action sentence, after the reason', () => {
    const reasons = [
      mapOfTable({ status: 'read-failed', reason: 'the first sectors could not be read (EIO)' }, 4 * MB),
      mapOfTable({ status: 'could-not-parse', diskSectors: 100, reason: 'bad header' }, 4 * MB),
      mapOfTable({ status: 'empty', diskSectors: 100, notes: [] }, 4 * MB)
    ]
    for (const map of reasons) {
      expect(map.status).toBe('couldnt-read')
      if (map.status !== 'couldnt-read') continue
      expect(map.reason.endsWith('. ' + COULDNT_READ_ACTION)).toBe(true)
      expect(COULDNT_READ_ACTION).toBe('Copy off what can still be read, back up, then set the card up again.')
    }
  })
})

