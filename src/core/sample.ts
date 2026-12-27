import { mkdir, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Drive } from './types'

/** A property of a DTB node: its name and its raw value bytes. */
export interface DtbProp {
  prop: string
  value: Buffer
}

/** A node of a DTB tree. The root node has the name "". */
export interface DtbNode {
  node: string
  items: DtbItem[]
}

/** Something inside a node: a property, a child node, or a NOP (a placeholder the reader must skip). */
export type DtbItem = DtbProp | DtbNode | 'nop'

const word = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}
const pad = (b: Buffer) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)])
/** A NUL-ended string value, as DTB stores names and hardware names. */
export const cstring = (text: string) => Buffer.from(`${text}\0`)

/** Builds a valid DTB from a tree of nodes. Used for the sample card and by tests, which can add nesting, NOPs and damage. */
export function encodeDtb(root: DtbNode): Buffer {
  const nameOffsets = new Map<string, number>()
  let stringsLength = 0
  const offsetOf = (name: string) => {
    let at = nameOffsets.get(name)
    if (at === undefined) {
      at = stringsLength
      nameOffsets.set(name, at)
      stringsLength += Buffer.byteLength(name) + 1
    }
    return at
  }
  const parts: Buffer[] = []
  const emit = (node: DtbNode) => {
    parts.push(word(1), pad(cstring(node.node)))
    for (const item of node.items) {
      if (item === 'nop') parts.push(word(4))
      else if ('node' in item) emit(item)
      else parts.push(word(3), word(item.value.length), word(offsetOf(item.prop)), pad(item.value))
    }
    parts.push(word(2))
  }
  emit(root)
  parts.push(word(9))
  const body = Buffer.concat(parts)
  const names = Buffer.concat([...nameOffsets.keys()].map((n) => cstring(n)))

  const reserve = Buffer.alloc(16)
  const structAt = 40 + reserve.length
  const stringsAt = structAt + body.length
  const total = stringsAt + names.length
  const header = [0xd00dfeed, total, structAt, stringsAt, 40, 17, 16, 0, names.length, body.length]
  return Buffer.concat([...header.map(word), reserve, body, names])
}

/**
 * The start-up sequence of the sample screen. Made up for the sample card: it is listed in data/screens.json
 * as "Sample panel", and no real screen uses it.
 */
export const SAMPLE_PANEL_INIT = cstring('sample-panel-init-v1')

/** Builds a small, valid DTB holding only the values this app reads. */
export function makeDtb(model: string, compatible: string[], options: { panelInit?: Buffer } = {}): Buffer {
  const items: DtbItem[] = [
    { prop: 'model', value: cstring(model) },
    { prop: 'compatible', value: Buffer.concat(compatible.map((c) => cstring(c))) }
  ]
  if (options.panelInit) items.push({ prop: 'panel-init-sequence', value: options.panelInit })
  return encodeDtb({ node: '', items })
}

const SAMPLE_GAMES: Record<string, number> = {
  gba: 42, snes: 38, nes: 31, genesis: 24, gb: 19, psx: 12, gbc: 11, n64: 6, ports: 5
}

/**
 * Invented titles that replace the last few "Sample game N" files of a console, so search and
 * duplicate finding have something to show. The count per console does not change.
 * Groups: Starlight Racer (gba, with a save on the Europe copy), Moonlit Garden (nes),
 * Iron Harbour (genesis, and gb as a different game with the same title), Pixel Knight (gb),
 * Crimson Tide Tactics (snes, a hack that is not a duplicate), Glass Orchard (psx, two discs).
 */
const NAMED_GAMES: Record<string, string[]> = {
  gba: ['Starlight Racer (USA).zip', 'Starlight Racer (Europe).zip', 'Copper Lagoon (USA).zip', 'Lantern Keeper (USA).zip'],
  nes: ['Moonlit Garden (Japan).zip', 'Moonlit Garden (USA) (Rev 1).zip', 'Lantern Quest (USA).zip'],
  snes: ['Crimson Tide Tactics (USA).zip', 'Crimson Tide Tactics (USA) (Hack).zip', 'Lantern Road (Japan).zip'],
  genesis: ['Iron Harbour (USA, Europe).zip', 'Iron Harbour (Europe).zip', 'Lantern Tide (USA).zip'],
  gb: ['Iron Harbour (USA).zip', 'Pixel Knight (Japan).zip', 'Pixel Knight (USA).zip'],
  psx: ['Glass Orchard (Disc 1).zip', 'Glass Orchard (Disc 2).zip']
}

/**
 * Apparent size of each console's sample games, in total. The files are sparse (truncate), so they
 * take almost no disk. The grand total stays under 200 MB, so it is safe on Windows and macOS too.
 */
const SAMPLE_TOTAL_BYTES: Record<string, number> = {
  gb: 128 * 1024,
  nes: 256 * 1024,
  snes: 1_572_864,
  gba: 12 * 1024 * 1024,
  n64: 12 * 1024 * 1024,
  psx: 72 * 1024 * 1024,
  genesis: 6 * 1024 * 1024,
  gbc: 1024 * 1024,
  ports: 5 * 1024
}

/** Bytes for each game file of a console: its total split evenly. */
export function sampleFileBytes(system: string, count: number): number {
  return Math.floor((SAMPLE_TOTAL_BYTES[system] ?? 0) / count)
}

/** The file name for game number `index` (1-based) of a console with `count` games. Ports are scripts, so they end in .sh. */
function sampleGameName(system: string, index: number, count: number): string {
  const named = NAMED_GAMES[system] ?? []
  const first = count - named.length + 1
  const ext = system === 'ports' ? '.sh' : '.zip'
  return index >= first ? named[index - first]! : `Sample game ${index}${ext}`
}

/** A few small saves so the demo backup has something in it. Each is 11 bytes of text. */
export const SAMPLE_SAVES: { folder: string; name: string }[] = [
  { folder: 'gba', name: 'Sample game 1.srm' },
  { folder: 'gba', name: 'Sample game 1.state' },
  { folder: 'gba', name: 'Sample game 1.state1' },
  { folder: 'gba', name: 'Sample game 1.state1.png' },
  { folder: 'snes', name: 'Sample game 1.srm' },
  { folder: 'snes', name: 'Sample game 1.state' },
  { folder: 'snes', name: 'Sample game 1.state.auto' },
  { folder: 'psx', name: 'Sample game 1.mcr' },
  { folder: 'psx', name: 'Sample game 1.srm' },
  { folder: 'psx', name: 'Sample game 1.state1' },
  { folder: 'n64', name: 'Sample game 1.eep' },
  { folder: 'n64', name: 'Sample game 1.fla' },
  { folder: 'gba', name: 'Starlight Racer (Europe).srm' }
]
const SAMPLE_SAVE_TEXT = 'sample save'

/** Creates a pretend card in a folder, so anyone can try the app without a handheld. The "games" are empty files. */
export async function makeSampleCard(folder: string): Promise<Drive> {
  const boot = join(folder, 'BOOT')
  const games = join(folder, 'EASYROMS')
  await mkdir(boot, { recursive: true })
  await writeFile(
    join(boot, 'boot.ini'),
    'odroidgoa-uboot-config\n# load mmc 1:1 ${dtb_loadaddr} old-screen.dtb\nload mmc 1:1 ${dtb_loadaddr} rk3326-r35s-linux.dtb\n'
  )
  await writeFile(
    join(boot, 'rk3326-r35s-linux.dtb'),
    makeDtb('Sample RK3326 handheld', ['sample,handheld', 'rockchip,rk3326'], { panelInit: SAMPLE_PANEL_INIT })
  )
  for (const [system, count] of Object.entries(SAMPLE_GAMES)) {
    await mkdir(join(games, system), { recursive: true })
    const size = sampleFileBytes(system, count)
    // Sparse: the apparent size is set, but no game data is written and nothing reads the bytes.
    await Promise.all(
      Array.from({ length: count }, async (_, i) => {
        const path = join(games, system, sampleGameName(system, i + 1, count))
        await writeFile(path, '')
        await truncate(path, size)
      })
    )
  }
  for (const save of SAMPLE_SAVES) {
    await writeFile(join(games, save.folder, save.name), SAMPLE_SAVE_TEXT)
  }
  // Not consoles: the BIOS folder and ArkOS's settings backup. Neither is ever listed as a console.
  await mkdir(join(games, 'bios'), { recursive: true })
  for (const name of ['sample-bios-1.bin', 'sample-bios-2.bin', 'sample-bios-3.bin']) {
    await writeFile(join(games, 'bios', name), 'sample bios')
  }
  await mkdir(join(games, 'backup'), { recursive: true })
  await writeFile(join(games, 'backup', 'arkosbackup.tar.gz'), 'sample backup')
  return {
    id: 'sample',
    name: 'Sample card',
    size: 64_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [
      { label: 'BOOT', filesystem: 'FAT32', size: 117_000_000, mountPath: boot },
      { label: null, filesystem: 'Linux', size: 8_000_000_000, mountPath: null },
      { label: 'EASYROMS', filesystem: 'exFAT', size: 55_000_000_000, mountPath: games }
    ]
  }
}
