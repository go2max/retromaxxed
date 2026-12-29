// Made-up PlayStation discs for the tests. Sectors are built here; no game data is used.

export const RAW = 2352
const MODE2_OFFSET = 24
const SYNC = Buffer.from([0x00, ...Array(10).fill(0xff), 0x00])

export interface DiscOptions {
  /** Raw 2352-byte sectors, mode 2 (true), or plain 2048-byte sectors (false). */
  raw?: boolean
  /** The program SYSTEM.CNF names. null leaves SYSTEM.CNF out. */
  boot?: string | null
  /** Whether the named program is on the disc. */
  bootOnDisc?: boolean
  /** Make the file shorter than its volume size. */
  cut?: boolean
  /** Add a PSP_GAME folder to the disc's main folder, as a PSP game has. */
  psp?: boolean
  /** Leave out the ISO 9660 header at sector 16. */
  noIso?: boolean
}

export function makeDisc(options: DiscOptions = {}): Buffer {
  const raw = options.raw ?? true
  const sector = raw ? RAW : 2048
  const offset = raw ? MODE2_OFFSET : 0
  const total = 24
  const disc = Buffer.alloc(total * sector)
  if (raw) for (let s = 0; s < total; s++) {
    SYNC.copy(disc, s * sector)
    disc[s * sector + 15] = 2
  }
  const put = (lba: number, data: Buffer) => data.copy(disc, lba * sector + offset)

  if (!options.noIso) {
    const pvd = Buffer.alloc(2048)
    pvd[0] = 1
    pvd.write('CD001', 1, 'latin1')
    pvd.writeUInt32LE(total, 80)
    pvd.writeUInt32LE(18, 158)
    pvd.writeUInt32LE(2048, 166)
    put(16, pvd)
  }

  const record = (name: string, lba: number, size: number) => {
    const nameBuf = Buffer.from(name, 'latin1')
    const len = 33 + nameBuf.length + ((nameBuf.length + 1) % 2)
    const r = Buffer.alloc(len)
    r[0] = len
    r.writeUInt32LE(lba, 2)
    r.writeUInt32LE(size, 10)
    r[32] = nameBuf.length
    nameBuf.copy(r, 33)
    return r
  }
  const dir: Buffer[] = [record('\u0000', 18, 2048), record('\u0001', 18, 2048)]
  if (options.psp) dir.push(record('PSP_GAME', 21, 2048))
  if (options.boot !== null) {
    const boot = options.boot ?? 'SLUS_000.01'
    const cnf = Buffer.from(`BOOT = cdrom:\\${boot};1\r\nVMODE=NTSC\r\n`, 'latin1')
    dir.push(record('SYSTEM.CNF;1', 19, cnf.length))
    put(19, cnf)
    if (options.bootOnDisc !== false) {
      dir.push(record(`${boot};1`, 20, 2048))
      put(20, Buffer.alloc(2048, 0x5a))
    }
  }
  put(18, Buffer.concat(dir))
  if (options.cut) return disc.subarray(0, disc.length - 5 * sector)
  return disc
}

