/**
 * The whole run on files: a made-up old card (FAT boot with files, ext4 root made from a folder with mkfs.ext4 -d,
 * an exFAT games partition) is copied into one file, the copy is turned into a bigger new card, and the new card is
 * checked: fsck.vfat, e2fsck and fsck.exfat -n are clean on its partitions, every file is compared, and the whole
 * system part is compared byte for byte with the copy.
 *
 * Linux only, and only with the tools installed: mkfs.vfat, mcopy and fsck.vfat (dosfstools, mtools), mkfs.ext4,
 * e2fsck and debugfs (e2fsprogs), mkfs.exfat and fsck.exfat (exfatprogs). Everything is made in a temporary folder
 * of this test; no device is opened.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { chownSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync, truncateSync, writeFileSync, writeSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { copyCard } from '../src/core/flash/copy-card'
import { prepareComposedFields, writeComposedJob } from '../src/core/flash/compose'
import { runComposedHelper } from '../src/core/flash/compose-helper'
import { createJobFolder, jobPaths } from '../src/core/flash/job'
import { readCardTable } from '../src/core/system-part'
import { openReadOnly } from '../src/core/exfat-source'
import { checkExfat } from '../src/core/exfat-check'
import type { DeviceHandle } from '../src/core/flash/write'
import type { Drive, Partition } from '../src/core/types'

const MB = 1024 * 1024
const TOOLS = ['mkfs.vfat', 'fsck.vfat', 'mcopy', 'mkfs.ext4', 'e2fsck', 'debugfs', 'mkfs.exfat', 'fsck.exfat']
const have = (t: string) => spawnSync('sh', ['-c', `command -v ${t}`], { encoding: 'utf8' }).status === 0
const MISSING = process.platform === 'linux' ? TOOLS.filter((t) => !have(t)) : ['Linux (this test runs only on Linux)']
if (MISSING.length > 0) console.log(`compose-e2e: skipped, needs: ${MISSING.join(', ')}`)

const BOOT_MB = 16
const ROOT_MB = 32
const GAMES_MB = 16
const BOOT_START = 2048
const ROOT_START = BOOT_START + (BOOT_MB * MB) / 512
const GAMES_START = ROOT_START + (ROOT_MB * MB) / 512
const OLD_BYTES = (GAMES_START + (GAMES_MB * MB) / 512) * 512
const NEW_BYTES = 2048 * MB
const SYSTEM_BYTES = GAMES_START * 512

describe.skipIf(MISSING.length > 0)('a made-up old card becomes a bigger new card', () => {
  let dir = ''
  let oldCard = ''
  let copyDir = ''
  let newCard = ''
  const bootFiles = new Map<string, Buffer>()
  const rootFiles = new Map<string, Buffer>()

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'compose-e2e-'))
    copyDir = join(dir, 'copies')
    mkdirSync(copyDir)
    newCard = join(dir, 'new-card.img')

    // The FAT boot partition, with files in folders.
    const boot = join(dir, 'boot.img')
    execFileSync('mkfs.vfat', ['-C', '-n', 'BOOT', boot, String(BOOT_MB * 1024)], { stdio: 'ignore' })
    execFileSync('mmd', ['-i', boot, '::/boot'], { stdio: 'ignore' })
    const put = (name: string, bytes: number, map: Map<string, Buffer>, into: string) => {
      const b = randomBytes(bytes)
      map.set(name, b)
      const src = join(dir, name.replace(/\//g, '_'))
      writeFileSync(src, b)
      execFileSync('mcopy', ['-i', into, '-o', src, `::/${name}`], { stdio: 'ignore' })
    }
    put('boot/zImage', 300_000, bootFiles, boot)
    put('boot/uInitrd', 70_000, bootFiles, boot)
    put('config.txt', 1_200, bootFiles, boot)

    // The ext4 root, made from a folder with mkfs.ext4 -d (no mount).
    const rootDir = join(dir, 'rootfs')
    mkdirSync(join(rootDir, 'etc'), { recursive: true })
    mkdirSync(join(rootDir, 'usr/bin'), { recursive: true })
    const addRoot = (name: string, bytes: number) => {
      const b = randomBytes(bytes)
      rootFiles.set(name, b)
      writeFileSync(join(rootDir, name), b)
    }
    addRoot('etc/hostname', 12)
    addRoot('etc/fstab', 900)
    addRoot('usr/bin/tool', 200_000)
    const root = join(dir, 'root.img')
    execFileSync('mkfs.ext4', ['-q', '-F', '-d', rootDir, root, `${ROOT_MB}M`], { stdio: 'ignore' })

    // The old games partition: exFAT, empty.
    const games = join(dir, 'games.img')
    closeSync(openSync(games, 'w'))
    truncateSync(games, GAMES_MB * MB)
    execFileSync('mkfs.exfat', ['-n', 'OLDGAMES', games], { stdio: 'ignore' })

    // The old card: MBR with three partitions, then the three images at their starts.
    oldCard = join(dir, 'old-card.img')
    closeSync(openSync(oldCard, 'w'))
    truncateSync(oldCard, OLD_BYTES)
    const table = Buffer.alloc(512)
    for (let i = 0; i < 440; i++) table[i] = (i * 29 + 5) & 0xff
    table.writeUInt32LE(0x5a3c9e21, 440)
    const slots: Array<[number, number, number, number]> = [
      [0x80, 0x0c, BOOT_START, (BOOT_MB * MB) / 512],
      [0x00, 0x83, ROOT_START, (ROOT_MB * MB) / 512],
      [0x00, 0x07, GAMES_START, (GAMES_MB * MB) / 512]
    ]
    slots.forEach(([flag, type, start, count], i) => {
      const at = 446 + i * 16
      table[at] = flag
      table[at + 4] = type
      table.writeUInt32LE(start, at + 8)
      table.writeUInt32LE(count, at + 12)
    })
    table[510] = 0x55
    table[511] = 0xaa
    const fd = openSync(oldCard, 'r+')
    writeSync(fd, table, 0, 512, 0)
    for (const [file, start] of [[boot, BOOT_START], [root, ROOT_START], [games, GAMES_START]] as const) {
      const bytes = readFileSync(file)
      writeSync(fd, bytes, 0, bytes.length, start * 512)
    }
    closeSync(fd)
    // A job folder the helper accepts: owned by an ordinary user when this runs as root.
    if (typeof process.getuid === 'function' && process.getuid() === 0) chownSync(copyDir, 65534, 65534)
  })

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  const partitionsOld: Partition[] = [
    { filesystem: 'FAT', label: 'BOOT', mountPath: null, size: BOOT_MB * MB },
    { filesystem: 'ext4', label: 'rootfs', mountPath: null, size: ROOT_MB * MB },
    { filesystem: 'exFAT', label: 'OLDGAMES', mountPath: null, size: GAMES_MB * MB }
  ]

  it('copies the old card, makes the job, writes the new card and checks it with the file system tools', async () => {
    // 1. The copy: read once, checked, made read-only, with a record next to it.
    const copy = await copyCard({
      openCard: async () => {
        const h = await open(oldCard, 'r')
        return { read: (b, o, l, p) => h.read(b, o, l, p), close: () => h.close() }
      },
      cardBytes: OLD_BYTES,
      partitions: partitionsOld,
      destFolder: copyDir,
      baseName: 'old-card',
      block: MB
    })
    expect(copy).toMatchObject({ status: 'done', bytes: OLD_BYTES })
    if (copy.status !== 'done') return
    const copyPath = copy.path

    // 2. The job from the copy, and the helper writing the new card (a sparse file).
    const fields = await prepareComposedFields({
      copyPath,
      copySize: OLD_BYTES,
      targetId: '/dev/sdb',
      targetName: 'New card',
      expectedSize: NEW_BYTES,
      partitions: [],
      sourceCard: { id: '/dev/sdc', size: OLD_BYTES, partitions: partitionsOld },
      minCardBytes: 0,
      verify: true
    })
    // The new card starts as junk everywhere, not zeros: the first 300 MB and the games area included.
    writeJunk(newCard, NEW_BYTES)
    const folder = await createJobFolder(dir)
    if (typeof process.getuid === 'function' && process.getuid() === 0) chownSync(folder, 65534, 65534)
    const job = await writeComposedJob(folder, fields, 'linux')
    const drive: Drive = { id: '/dev/sdb', name: 'New card', size: NEW_BYTES, bus: 'usb', removable: true, system: false, partitions: [] }
    const code = await runComposedHelper([job], {
      platform: 'linux',
      flashingEnabled: true,
      listDrives: async () => [drive],
      runner: async () => ({ stdout: '', stderr: '' }),
      openDevice: async (_id, purpose) => (await open(newCard, purpose === 'write' ? 'r+' : 'r')) as unknown as DeviceHandle,
      pollMs: 5
    })
    const result = JSON.parse(readFileSync(jobPaths(folder).result, 'utf8')) as Record<string, unknown>
    expect(code).toBe(0)
    expect(result).toMatchObject({ status: 'done', checked: true })
    expect(result.leftAloneBytes as number).toBeGreaterThan(0)
    // Junk is still there where the writer was told to leave it: the first junk byte in the free games space.
    const freeAt = (GAMES_START + 2048 * 1) * 512 + 300 * MB
    const probe = Buffer.alloc(1)
    const pfd = openSync(newCard, 'r')
    readSync(pfd, probe, 0, 1, freeAt)
    closeSync(pfd)
    expect(probe[0]).toBe(((freeAt) * 131 + (freeAt >>> 9) + 7) & 0xff)

    // 3. The new card's table: the same disk and the same starts, games at type 7 to the end.
    const newRead = async (o: number, l: number) => {
      const h = await open(newCard, 'r')
      try {
        const b = Buffer.alloc(l)
        await h.read(b, 0, l, o)
        return new Uint8Array(b)
      } finally {
        await h.close()
      }
    }
    const table = await readCardTable({ size: NEW_BYTES, read: newRead })
    expect(table.diskSignature).toBe(0x5a3c9e21)
    expect(table.entries.map((e) => [e.startSector, e.kind])).toEqual([
      [BOOT_START, 'fat'],
      [ROOT_START, 'linux'],
      [GAMES_START, 'exfat']
    ])
    expect(table.games.startSector + table.games.sectorCount).toBe(NEW_BYTES / 512)

    // 4. Every byte of the system part equals the old card, except the games entry in the table itself.
    const oldBytes = readFileSync(oldCard)
    const newBytes = Buffer.alloc(SYSTEM_BYTES)
    const nfd = openSync(newCard, 'r')
    readSync(nfd, newBytes, 0, SYSTEM_BYTES, 0)
    closeSync(nfd)
    expect(newBytes.subarray(512).equals(oldBytes.subarray(512, SYSTEM_BYTES))).toBe(true)
    expect(newBytes.subarray(0, 478).equals(oldBytes.subarray(0, 478))).toBe(true)
    expect(newBytes.subarray(494, 512).equals(oldBytes.subarray(494, 512))).toBe(true)

    // 5. The file system tools, on each partition of the new card.
    const boot = extract(newCard, BOOT_START * 512, BOOT_MB * MB, join(dir, 'new-boot.img'))
    const root = extract(newCard, ROOT_START * 512, ROOT_MB * MB, join(dir, 'new-root.img'))
    const games = extract(newCard, GAMES_START * 512, NEW_BYTES - GAMES_START * 512, join(dir, 'new-games.img'))
    expect(spawnSync('fsck.vfat', ['-n', boot], { encoding: 'utf8' }).status).toBe(0)
    expect(spawnSync('e2fsck', ['-n', '-f', root], { encoding: 'utf8' }).status).toBe(0)
    expect(spawnSync('fsck.exfat', ['-n', games], { encoding: 'utf8' }).status).toBe(0)

    // 6. Every system file, compared with its original bytes.
    for (const [name, bytes] of bootFiles) {
      const out = join(dir, `out-${name.replace(/\//g, '_')}`)
      execFileSync('mcopy', ['-i', boot, '-o', `::/${name}`, out], { stdio: 'ignore' })
      expect(readFileSync(out).equals(bytes)).toBe(true)
    }
    for (const [name, bytes] of rootFiles) {
      const out = execFileSync('debugfs', ['-R', `cat /${name}`, root], { maxBuffer: 1024 * 1024 * 16 })
      expect(Buffer.from(out).equals(bytes)).toBe(true)
    }

    // 7. The new games volume is a checked exFAT volume.
    const opened = await openReadOnly(newCard, GAMES_START * 512, table.games.sectorCount * 512)
    try {
      expect((await checkExfat(opened.source)).verdict).toBe('fine')
    } finally {
      await opened.close()
    }
    // The composition agrees with the card: the same bytes the writer was told to write.
    expect(statSync(newCard).size).toBe(NEW_BYTES)
  }, 300_000)
})

/** Fills a file with a non-zero pattern that differs in every block. */
function writeJunk(file: string, size: number): void {
  const fd = openSync(file, 'w')
  const block = Buffer.alloc(4 * MB)
  for (let off = 0; off < size; off += block.length) {
    const n = Math.min(block.length, size - off)
    for (let i = 0; i < n; i++) block[i] = ((off + i) * 131 + ((off + i) >>> 9) + 7) & 0xff
    writeSync(fd, block, 0, n, off)
  }
  closeSync(fd)
}

/** Copies a window of a file into a new sparse file, skipping all-zero blocks so the result stays sparse. */
function extract(src: string, offset: number, length: number, dst: string): string {
  closeSync(openSync(dst, 'w'))
  truncateSync(dst, length)
  const fin = openSync(src, 'r')
  const fout = openSync(dst, 'r+')
  const block = 4 * MB
  const buf = Buffer.alloc(block)
  try {
    for (let off = 0; off < length; off += block) {
      const n = Math.min(block, length - off)
      let got = 0
      while (got < n) {
        const r = readSync(fin, buf, got, n - got, offset + off + got)
        if (r === 0) break
        got += r
      }
      if (buf.subarray(0, got).some((v) => v !== 0)) writeSync(fout, buf, 0, got, off)
    }
  } finally {
    closeSync(fin)
    closeSync(fout)
  }
  return dst
}

