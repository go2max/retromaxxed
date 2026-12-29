/*
 * Runs only on a real Mac or Windows machine that asks for it (RK3326_COMPOSED_DISK=1, from .github/workflows/mac-disk.yml
 * or windows-disk.yml). It makes a small made-up old card as a file, copies it, and writes the composed card onto a
 * virtual disk that this test created itself (a disk image on a Mac, a VHD on Windows). Then the operating system
 * reads it: the games partition is checked (diskutil verifyVolume, or chkdsk), mounted, given a file, and ejected.
 * It never touches a real drive: the only disk written is the one this test attached, and its number is checked first.
 *
 * The write uses the same composition and the same writer as the app (compose.ts, compose-write.ts) and the raw
 * device path of the platform. The app's drive gate is not run here: the gate refuses disk images, by design.
 */
import { execFileSync } from 'node:child_process'
import { closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, writeSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { listMac } from '../src/core/drives'
import { prepareComposedFields, composeFor } from '../src/core/flash/compose'
import { writeComposedCard } from '../src/core/flash/compose-write'
import { rawDevicePath } from '../src/core/flash/guard'
import { openReadOnly } from '../src/core/exfat-source'

const MB = 1024 * 1024
const MAC = process.platform === 'darwin'
const WIN = process.platform === 'win32'
const ON = (MAC || WIN) && process.env['RK3326_COMPOSED_DISK'] === '1'
const NEW_BYTES = 1100 * MB
const BOOT_START = 2048
const ROOT_START = 18432
const GAMES_START = 34816
const OLD_BYTES = (GAMES_START + 32768) * 512

/** Every command here has a limit, so a stuck tool fails the test with its name instead of holding the job until it is cancelled. */
const LIMIT = { timeout: 120_000, killSignal: 'SIGKILL' as const }

const WORK = mkdtempSync(join(tmpdir(), 'composed-disk-'))
afterAll(() => {
  // On Windows a VHD that is still attached cannot be deleted: say so, do not fail the suite for it.
  try {
    rmSync(WORK, { recursive: true, force: true })
  } catch (e) {
    console.log(`cleanup skipped: ${String(e)}`)
  }
})

/** A made-up old card as a file: MBR, a FAT boot and a Linux root of junk bytes, an exFAT games partition. */
function makeOldCard(path: string): void {
  const b = Buffer.alloc(OLD_BYTES)
  for (let i = 0; i < b.length; i++) b[i] = (i * 31 + (i >>> 9)) & 0xff
  // The table is zero except for the three slots below: junk in the unused slot would be a bad table.
  b.fill(0, 446, 510)
  const slot = (i: number, flag: number, type: number, start: number, count: number) => {
    const at = 446 + i * 16
    b[at] = flag
    b[at + 4] = type
    b.writeUInt32LE(start, at + 8)
    b.writeUInt32LE(count, at + 12)
  }
  slot(0, 0x80, 0x0c, BOOT_START, ROOT_START - BOOT_START)
  slot(1, 0, 0x83, ROOT_START, GAMES_START - ROOT_START)
  slot(2, 0, 0x07, GAMES_START, 32768)
  b.writeUInt32LE(0x5a3c9e21, 440)
  b[510] = 0x55
  b[511] = 0xaa
  writeFileSync(path, b)
  writeFileSync(path.replace(/\.img$/, '.json'), JSON.stringify({ format: 'rk3326-card-copy', version: 1, gaps: [], status: 'complete' }))
}

/** The copy's own checks, then the composed write onto the raw device of the disk this test attached. */
async function writeOnto(device: string, copy: string): Promise<void> {
  const fields = await prepareComposedFields({
    copyPath: copy,
    copySize: OLD_BYTES,
    targetId: device,
    targetName: 'Test disk',
    expectedSize: NEW_BYTES,
    partitions: [],
    sourceCard: { id: 'old', size: OLD_BYTES, partitions: [] },
    minCardBytes: 0,
    verify: true
  })
  const opened = await openReadOnly(copy, 0, OLD_BYTES)
  const comp = await composeFor(fields, opened.source)
  await opened.close()
  const result = await writeComposedCard(rawDevicePath(device, process.platform), copy, OLD_BYTES, fields.systemBytes, fields.systemSha256, comp, {
    verify: true,
    blockBytes: 4 * MB
  })
  expect(result.outcome).toEqual({ status: 'done', bytes: comp.writtenBytes, checked: true })
  expect(result.leftAloneBytes).toBeGreaterThan(0)
}

/** The write itself is checked on the bytes too: the table of the new disk reads back. */
function expectTable(device: string): void {
  const raw = Buffer.alloc(512)
  const fd = openSync(rawDevicePath(device, process.platform), 'r')
  try {
    readSync512(fd, raw)
  } finally {
    closeSync(fd)
  }
  expect(raw.readUInt32LE(440)).toBe(0x5a3c9e21)
  const at = 446 + 2 * 16
  expect(raw[at + 4]).toBe(0x07)
  expect(raw.readUInt32LE(at + 8)).toBe(GAMES_START)
}

function readSync512(fd: number, buf: Buffer): void {
  readSync(fd, buf, 0, 512, 0)
}

describe.runIf(ON && MAC)('a composed card on a Mac', () => {
  it('writes the composed card onto a disk image, mounts the games partition, verifies it, writes a file, ejects', { timeout: 300_000 }, async () => {
    const copy = join(WORK, 'old-card.img')
    makeOldCard(copy)
    const image = join(WORK, 'new-card.sparseimage')
    execFileSync('hdiutil', ['create', '-size', '1100m', '-type', 'SPARSE', '-layout', 'NONE', join(WORK, 'new-card')], { ...LIMIT, stdio: 'inherit' })
    const out = execFileSync('hdiutil', ['attach', '-nomount', '-noverify', '-noautofsck', '-nobrowse', image], { ...LIMIT, encoding: 'utf8' })
    console.log(out)
    const device = /^\/dev\/(disk\d+)\b/m.exec(out)?.[1]
    if (!device || device === 'disk0') throw new Error(`no image disk: ${out}`)
    const id = `/dev/${device}`
    try {
      await writeOnto(id, copy)
      execFileSync('hdiutil', ['detach', id, '-force'], { ...LIMIT, stdio: 'inherit' })
      // Attach again so macOS reads the new partition table.
      const again = execFileSync('hdiutil', ['attach', '-noverify', '-noautofsck', image], { ...LIMIT, encoding: 'utf8' })
      console.log(again)
      const id2 = /^\/dev\/(disk\d+)\b/m.exec(again)?.[1]
      expect(id2).toBeTruthy()
      const [card] = await listMac(id2!)
      const games = card!.partitions.find((p) => p.label === 'EASYROMS')
      expect(games).toBeTruthy()
      expect(games!.filesystem).toBe('exFAT')
      expect(games!.mountPath).toBeTruthy()
      execFileSync('diskutil', ['verifyVolume', games!.mountPath!], { ...LIMIT, stdio: 'inherit' })
      writeFileSync(join(games!.mountPath!, 'hello.txt'), 'written by the composed write test\n')
      execFileSync('sync', [], LIMIT)
      expect(readFileSync(join(games!.mountPath!, 'hello.txt'), 'utf8')).toMatch(/composed write/)
      execFileSync('diskutil', ['eject', `/dev/${id2}`], { ...LIMIT, stdio: 'inherit' })
    } finally {
      try {
        execFileSync('hdiutil', ['detach', id, '-force'], { ...LIMIT, stdio: 'ignore' })
      } catch {
        // already detached
      }
    }
  })
})

/**
 * Windows copy of a card that stays mounted: a clean copy must match its second read; a card changed between the
 * reads (here: a byte in the free games space, changed while the copy waits between its two reads, and changed
 * back afterwards) must be reported with the byte where it differs, and nothing kept.
 */
async function copyWhileMounted(id: string, number: number, letter: string, ps: (s: string) => string): Promise<void> {
  const { copyCard } = await import('../src/core/flash/copy-card')
  const { open } = await import('node:fs/promises')
  const dir = join(WORK, 'copies')
  mkdirSync(dir)
  const reader = async () => {
    const h = await open(rawDevicePath(id, 'win32'), 'r')
    return { read: (b: Buffer, o: number, l: number, p: number) => h.read(b, o, l, p), close: () => h.close() }
  }
  const flush = async () => {
    ps(`Write-VolumeCache -DriveLetter '${letter}'`)
  }
  const common = { openCard: reader, cardBytes: NEW_BYTES, partitions: [], freeBytes: async () => 10 * 1024 * 1024 * 1024, block: 4 * MB, twoReads: true, flush }
  const t0 = Date.now()
  const clean = await copyCard({ ...common, destFolder: dir, baseName: 'clean', onProgress: (d: number, _t: number, stage: string) => { if (d === NEW_BYTES || d === 0) console.log(`copy ${stage} ${d} at ${Date.now() - t0} ms`) } })
  console.log(`clean copy: ${JSON.stringify(clean).slice(0, 200)}`)
  expect(clean).toMatchObject({ status: 'done', bytes: NEW_BYTES })

  // The changed card: a byte in the free games space changes between the reads, and is changed back after the copy.
  // A raw disk is read and written in whole sectors: the byte is changed inside its 512-byte sector.
  const X = GAMES_START * 512 + 5 * MB + 3
  const SECTOR_AT = X - (X % 512)
  const readSector = (): Buffer => {
    const b = Buffer.alloc(512)
    const fd = openSync(rawDevicePath(id, 'win32'), 'r')
    try {
      readSync(fd, b, 0, 512, SECTOR_AT)
    } finally {
      closeSync(fd)
    }
    return b
  }
  const original = readSector()[X % 512] ?? 0
  const writeByte = (value: number) => {
    const sector = readSector()
    sector[X % 512] = value
    ps(`Set-Disk -Number ${number} -IsOffline $true`)
    const fd = openSync(rawDevicePath(id, 'win32'), 'r+')
    try {
      writeSync(fd, sector, 0, 512, SECTOR_AT)
    } finally {
      closeSync(fd)
    }
    ps(`Set-Disk -Number ${number} -IsOffline $false`)
  }
  const writeAt = writeByte
  // The change happens after the first read and before the second one (the flush runs between them).
  const changed = await copyCard({
    ...common,
    destFolder: dir,
    baseName: 'changed',
    flush: async () => {
      writeAt(original ^ 0xff)
    }
  })
  expect(changed).toMatchObject({ status: 'incomplete', reason: 'card-changed', position: X })
  expect(readdirSync(dir).filter((n) => n.startsWith('changed'))).toEqual([])
  writeAt(original) // put back what the test changed
}

describe.runIf(ON && WIN)('a composed card on Windows', () => {
  it('writes the composed card onto a VHD, runs chkdsk on the games partition, writes a file, dismounts', { timeout: 300_000 }, async () => {
    const copy = join(WORK, 'old-card.img')
    makeOldCard(copy)
    const vhd = join(WORK, 'new-card.vhdx')
    const ps = (script: string) => execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { ...LIMIT, encoding: 'utf8' }).trim()
    ps(`New-VHD -Path '${vhd}' -SizeBytes ${NEW_BYTES} -Dynamic | Out-Null; Mount-VHD -Path '${vhd}' | Out-Null`)
    const number = Number(ps(`(Get-DiskImage -ImagePath '${vhd}' | Get-Disk).Number`))
    expect(Number.isInteger(number)).toBe(true)
    const id = `\\\\.\\PHYSICALDRIVE${number}`
    try {
      ps(`Set-Disk -Number ${number} -IsOffline $true`)
      await writeOnto(id, copy)
      ps(`Dismount-VHD -Path '${vhd}'; Mount-VHD -Path '${vhd}' | Out-Null; Set-Disk -Number ${number} -IsOffline $false`)
      expectTable(id)
      const letter = ps(`(Get-Partition -DiskNumber ${number} | Where-Object { $_.Type -notin 'Reserved' } | Get-Volume | Where-Object { $_.FileSystemLabel -eq 'EASYROMS' }).DriveLetter`)
      expect(letter).toMatch(/^[A-Z]$/)
      const drive = `${letter}:`
      execFileSync('chkdsk', [drive], { ...LIMIT, stdio: 'inherit' })
      writeFileSync(join(`${drive}\\`, 'hello.txt'), 'written by the composed write test\r\n')
      expect(existsSync(join(`${drive}\\`, 'hello.txt'))).toBe(true)
      // The copy of the mounted card (Windows cannot unmount it): two reads, flush first, compare with the file.
      await copyWhileMounted(id, number, letter, ps)
    } finally {
      try {
      ps(`Set-Disk -Number ${number} -IsOffline $true -ErrorAction SilentlyContinue; Dismount-VHD -Path '${vhd}' -ErrorAction SilentlyContinue`)
    } catch (e) {
      console.log(`dismount: ${String(e)}`)
    }
    }
  })
})
