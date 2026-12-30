import { mkdir, truncate, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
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

/** CRC-32 table for PNG chunks. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Buffer): number {
  let c = 0xffffffff
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}

/** A small 8-bit RGB PNG, built by hand. `pixel` gives the colour at each point. Used for the sample card, the tests and the handheld screen picture. */
export function makePng(width: number, height: number, pixel: (x: number, y: number) => [number, number, number]): Buffer {
  const stride = width * 3 + 1
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y)
      const at = y * stride + 1 + x * 3
      raw[at] = r
      raw[at + 1] = g
      raw[at + 2] = b
    }
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8 // bit depth
  header[9] = 2 // colour type: RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

/** Games with their own simple coloured picture: console folder and sample number. */
const SAMPLE_COLOURED: [string, number][] = [
  ['gba', 1], ['gba', 2], ['gba', 3], ['nes', 1], ['nes', 2], ['snes', 1], ['snes', 2],
  ['genesis', 1], ['gb', 1], ['gb', 2], ['psx', 1]
]
/** Eight different games in gba that share one grey cartridge drawing. Each has a different title, so it is a placeholder. */
const SAMPLE_PLACEHOLDERS = [11, 12, 13, 14, 15, 16, 17, 18]

function colouredPicture(index: number): Buffer {
  const base: [number, number, number] = [(index * 70) % 256, (index * 130 + 60) % 256, (index * 40 + 200) % 256]
  return makePng(320, 240, (_x, y) => (Math.floor(y / 24) % 2 === 0 ? base : [255 - base[0], 255 - base[1], 255 - base[2]]))
}

/** A grey cartridge on a light grey background. The same bytes for every placeholder game. */
function cartridgePicture(): Buffer {
  return makePng(320, 240, (x, y) => {
    const inBody = x >= 100 && x < 220 && y >= 40 && y < 200
    const inLabel = x >= 120 && x < 200 && y >= 80 && y < 150
    const inSlot = x >= 135 && x < 185 && y >= 190 && y < 200
    if (inSlot) return [70, 70, 70]
    if (inLabel) return [150, 150, 150]
    if (inBody) return [110, 110, 110]
    return [200, 200, 200]
  })
}

/**
 * Pictures for a few sample games, in the place the handheld's menu looks: <console>/images/<name>-image.png.
 * Eleven games have their own picture, eight share one cartridge drawing, and gb's game list points one
 * game at a picture file that isn't there. Every other game has none.
 */
async function writeSamplePictures(games: string): Promise<void> {
  const write = async (system: string, name: string, bytes: Buffer) => {
    await mkdir(join(games, system, 'images'), { recursive: true })
    await writeFile(join(games, system, 'images', `${name}-image.png`), bytes)
  }
  for (const [i, [system, number]] of SAMPLE_COLOURED.entries()) {
    await write(system, `Sample game ${number}`, colouredPicture(i + 1))
  }
  const cartridge = cartridgePicture()
  for (const number of SAMPLE_PLACEHOLDERS) await write('gba', `Sample game ${number}`, cartridge)
  await writeFile(
    join(games, 'gb', 'gamelist.xml'),
    [
      '<?xml version="1.0"?>',
      '<gameList>',
      '  <game>',
      '    <path>./Sample game 3.zip</path>',
      '    <name>Sample game 3</name>',
      '    <image>./images/Sample game 3-image.png</image>',
      '  </game>',
      '</gameList>',
      ''
    ].join('\n')
  )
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

/** Fixed modified times for the sample logs, so the Logs tab always lists them in the same order. */
const SAMPLE_LOG_TIMES = {
  startUp: Date.UTC(2026, 11, 20, 9, 14),
  settings: Date.UTC(2026, 11, 18, 18, 2),
  port: Date.UTC(2026, 11, 25, 21, 40)
}

/** A small, real ArkOS-style settings archive (gzip + tar) of made-up settings. No Wi-Fi, no passwords. */
const SAMPLE_SETTINGS_ARCHIVE =
  'H4sIAAAAAAAC/+2XXWuDMBSGvfZXiD9ATY0VRj+u1l0VyhyDMUoJNrZhaZR8lP38xbUrm2UUihU2z3OTcHLhxctzzjHIS1Gw' +
  'TSipliWR+TZ0WieypEnyeVqa5/kdocEQOV7idIBRmkj7eaefBGf5n25BXmxay3+I8e/527B/5h+nceR4EeR/c/ZsTctVYThX' +
  'uaRUeGPP19JQ3z28qF1Z6m1dLQhXtuwA/9v/Y2FuKiqGeMGN+n6/pilc9B+lDf9TjBD43wVEVTTXtd/4Lga7++c/3RlONCuF' +
  '9aA+QqpWimrNxEa1tAFc9B835z/GgwT874LR9H3HvT2VymY/9lEQ+dOJOzoMAS+cQEfox/yvKqWqKlxkizB7yZ7u58dKwAS7' +
  'uf9x3PQ/Bv+74fWBCioJX7ozJpV+NPUfwKxe9cH8Pvm/Nvnb1wZwGv8tuH+l/ygB/7vxf06YWLrZMfLnwyJgewAC/wEAAAAA' +
  'AAAAAAAAAADgr/MBJyNlqQAoAAA='

/** Writes one start-up log, one settings log and one port log, each with its own time. Nothing here is a game. */
async function writeSampleLogs(boot: string, games: string): Promise<void> {
  const logs: [string, string, number][] = [
    [
      join(boot, 'sd1p3_scan.log'),
      [
        'Scan started at 2026-12-20 09:14:02',
        'SD1p3 scan started',
        'Checking the file system',
        'Bad directory entries removed: 2',
        'SD1p3 scan result: repaired',
        'Scan finished.',
        ''
      ].join('\n'),
      SAMPLE_LOG_TIMES.startUp
    ],
    [
      join(games, 'backup', 'arkosbackup.log'),
      ['Settings backup started', 'Backed up 14 files', 'Settings backup finished. Nothing was left out.', ''].join('\n'),
      SAMPLE_LOG_TIMES.settings
    ],
    [
      join(games, 'ports', 'Sample Port', 'log.txt'),
      [
        'Sample Port starting',
        'Loading controller map',
        'warning: no controller map, using the default layout',
        'warning: no save found, starting a new one',
        'libSDL2-2.0.so.0: cannot open shared object file: No such file or directory',
        'Sample Port could not start',
        ''
      ].join('\n'),
      SAMPLE_LOG_TIMES.port
    ]
  ]
  for (const [path, text, time] of logs) {
    await mkdir(join(path, '..'), { recursive: true })
    await writeFile(path, text)
    const when = new Date(time)
    await utimes(path, when, when)
  }
}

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
  await writeSamplePictures(games)
  // Not consoles: the BIOS folder and ArkOS's settings backup. Neither is ever listed as a console.
  await mkdir(join(games, 'bios'), { recursive: true })
  for (const name of ['sample-bios-1.bin', 'sample-bios-2.bin', 'sample-bios-3.bin']) {
    await writeFile(join(games, 'bios', name), 'sample bios')
  }
  await mkdir(join(games, 'backup'), { recursive: true })
  const archive = join(games, 'backup', 'arkosbackup.tar.gz')
  await writeFile(archive, Buffer.from(SAMPLE_SETTINGS_ARCHIVE, 'base64'))
  await utimes(archive, SAMPLE_LOG_TIMES.settings / 1000, SAMPLE_LOG_TIMES.settings / 1000)
  await writeSampleLogs(boot, games)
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
