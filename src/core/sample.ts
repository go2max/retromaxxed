import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Drive } from './types'

/** Builds a small, valid DTB holding only the values this app reads. */
export function makeDtb(model: string, compatible: string[]): Buffer {
  const word = (n: number) => {
    const b = Buffer.alloc(4)
    b.writeUInt32BE(n)
    return b
  }
  const pad = (b: Buffer) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)])
  const names = Buffer.from('model\0compatible\0')
  const prop = (nameAt: number, value: string) => {
    const v = Buffer.from(value)
    return Buffer.concat([word(3), word(v.length), word(nameAt), pad(v)])
  }
  const body = Buffer.concat([
    word(1), word(0),
    prop(0, `${model}\0`),
    prop(6, compatible.map((c) => `${c}\0`).join('')),
    word(2), word(9)
  ])
  const reserve = Buffer.alloc(16)
  const structAt = 40 + reserve.length
  const stringsAt = structAt + body.length
  const total = stringsAt + names.length
  const header = [0xd00dfeed, total, structAt, stringsAt, 40, 17, 16, 0, names.length, body.length]
  return Buffer.concat([...header.map(word), reserve, body, names])
}

const SAMPLE_GAMES: Record<string, number> = {
  gba: 42, snes: 38, nes: 31, genesis: 24, gb: 19, psx: 12, gbc: 11, n64: 6, ports: 5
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
  { folder: 'n64', name: 'Sample game 1.fla' }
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
    makeDtb('Sample RK3326 handheld', ['sample,handheld', 'rockchip,rk3326'])
  )
  for (const [system, count] of Object.entries(SAMPLE_GAMES)) {
    await mkdir(join(games, system), { recursive: true })
    await Promise.all(
      Array.from({ length: count }, (_, i) => writeFile(join(games, system, `Sample game ${i + 1}.zip`), ''))
    )
  }
  for (const save of SAMPLE_SAVES) {
    await writeFile(join(games, save.folder, save.name), SAMPLE_SAVE_TEXT)
  }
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
