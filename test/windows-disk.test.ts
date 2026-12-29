import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { listDrives } from '../src/core/drives'
import { checkFormattedCard } from '../src/core/flash/format'
import { WINDOWS_BUS_LINE, windowsScript, type FormatSpec } from '../src/core/flash/format-plan'
import { encodePowerShell } from '../src/core/flash/platform'

/*
 * Runs only on a Windows machine that asks for it (.github/workflows/windows-disk.yml). It makes a virtual disk (a VHDX
 * file in the temp folder), attaches it with diskpart, and finds its disk number by its file path. Every command after
 * that names only that disk number. Nothing else on the machine is touched: the file is detached and deleted at the end
 * of each check, even when a check fails.
 *
 * A virtual disk's bus is "File Backed Virtual", not USB, SD or MMC. So the script as shipped refuses it. The test
 * widens the bus list in that one line, and only in the copy it runs, to get through the rest of the script.
 */
const ON = process.platform === 'win32' && process.env['RK3326_WINDOWS_DISK'] === '1'
// Asking for this check on another system must fail loudly, not skip silently.
if (process.env['RK3326_WINDOWS_DISK'] === '1' && process.platform !== 'win32') throw new Error('RK3326_WINDOWS_DISK=1 needs Windows')
const SIZE_MB = 3072
const SIZE = SIZE_MB * 1024 * 1024
const VIRTUAL_BUSES = `'MMC','FileBackedVirtual','File Backed Virtual')`

interface Ps {
  code: number
  out: string
  /** What PowerShell complained about, so a failed check says why. */
  err: string
}

/** Runs a PowerShell script the same way the app does: base64 of UTF-16, no shell. Returns the exit code and output. */
function ps(script: string): Ps {
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShell(script)], {
      encoding: 'utf8',
      timeout: 5 * 60_000,
      windowsHide: true
    })
    return { code: 0, out, err: '' }
  } catch (error) {
    const e = error as { status?: number; stdout?: unknown; stderr?: unknown }
    return { code: typeof e.status === 'number' ? e.status : -1, out: String(e.stdout ?? ''), err: String(e.stderr ?? '').slice(0, 1500) }
  }
}

/** Lists in an array even when Windows PowerShell 5 writes one item as an object. */
function asList<T>(value: T | T[] | undefined | null): T[] {
  return ([] as T[]).concat(value ?? [])
}

interface CardState {
  style: string
  size: number
  partitions: { size: number; letter: string | null; filesystem: string | null; label: string | null }[]
}

/** The disk's partition style, size and partitions, read by Windows. Read only. */
function state(n: number): CardState {
  const r = ps(`
$ErrorActionPreference = 'Stop'
$d = Get-Disk -Number ${n}
$parts = @(Get-Partition -DiskNumber ${n} -ErrorAction SilentlyContinue | ForEach-Object {
  $v = $_ | Get-Volume -ErrorAction SilentlyContinue
  $l = if ([int]$_.DriveLetter -ne 0) { [string]$_.DriveLetter } else { $null }
  @{ size = [uint64]$_.Size; letter = $l; filesystem = $v.FileSystem; label = $v.FileSystemLabel }
})
ConvertTo-Json -InputObject @{ style = [string]$d.PartitionStyle; size = [uint64]$d.Size; partitions = $parts } -Depth 5 -Compress
`)
  expect(r.code).toBe(0)
  const parsed = JSON.parse(r.out) as CardState
  return { style: parsed.style, size: Number(parsed.size), partitions: asList(parsed.partitions) }
}

/** The one disk made from this file. Stops unless exactly one disk's location is this file. */
function findDisk(vhdx: string): number {
  const r = ps(`
$ErrorActionPreference = 'Stop'
$list = @(Get-Disk | ForEach-Object { @{ number = [int]$_.Number; location = [string]$_.Location; boot = [bool]$_.IsBoot; system = [bool]$_.IsSystem; size = [uint64]$_.Size } })
ConvertTo-Json -InputObject $list -Depth 3 -Compress
`)
  expect(r.code).toBe(0)
  const disks = asList(JSON.parse(r.out) as { number: number; location: string; boot: boolean; system: boolean; size: number }[])
  const mine = disks.filter((d) => d.location.toLowerCase() === vhdx.toLowerCase())
  if (mine.length !== 1) throw new Error(`expected one disk for ${vhdx}, found ${mine.length} among ${disks.map((d) => d.location).join(' | ')}`)
  const disk = mine[0]!
  if (disk.number === 0 || disk.boot || disk.system) throw new Error('the virtual disk looks like a system disk: stopping')
  if (Number(disk.size) !== SIZE) throw new Error(`the virtual disk is ${disk.size} bytes, expected ${SIZE}`)
  return disk.number
}

function spec(n: number, size = SIZE): FormatSpec {
  return { id: `\\\\.\\PHYSICALDRIVE${n}`, label: 'ROMS2', size }
}

/** The shipped script with its bus list widened, for this test only. The line must be there exactly once. */
function widenedScript(n: number, size = SIZE): string {
  const script = windowsScript(spec(n, size))
  expect(script.split(WINDOWS_BUS_LINE).length - 1).toBe(1)
  const widened = WINDOWS_BUS_LINE.replace(`'MMC')`, VIRTUAL_BUSES)
  return script.replace(WINDOWS_BUS_LINE, () => widened)
}

/**
 * Makes a 3 GB virtual disk, attaches it, and runs the check with its disk number. "used" puts an NTFS partition with a
 * file on it first, as on a used card. "raw" leaves the disk with no partition table. Always detaches and deletes.
 */
async function withCard(kind: 'raw' | 'used', check: (n: number) => void | Promise<void>): Promise<void> {
  // The full name: the temp folder can be a short one (RUNNER~1), and Windows reports a disk's file by its long name.
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'win-card-')))
  const vhdx = join(folder, 'card.vhdx')
  const attachFile = join(folder, 'attach.txt')
  let problem: unknown = null
  try {
    writeFileSync(attachFile, `create vdisk file="${vhdx}" maximum=${SIZE_MB} type=expandable\r\nselect vdisk file="${vhdx}"\r\nattach vdisk\r\nexit\r\n`)
    execFileSync('diskpart', ['/s', attachFile], { encoding: 'utf8', windowsHide: true })
    const n = findDisk(vhdx)
    if (kind === 'used') {
      const seeded = ps(`
$ErrorActionPreference = 'Stop'
Initialize-Disk -Number ${n} -PartitionStyle MBR
$p = New-Partition -DiskNumber ${n} -UseMaximumSize -AssignDriveLetter
Format-Volume -Partition $p -FileSystem NTFS -NewFileSystemLabel 'OLDCARD' -Confirm:$false | Out-Null
$letter = (Get-Partition -DiskNumber ${n} -PartitionNumber $p.PartitionNumber).DriveLetter
Set-Content -Path ("$($letter):\\old.txt") -Value 'old card'
`)
      expect(seeded.code).toBe(0)
    }
    await check(n)
  } catch (error) {
    problem = error
  } finally {
    try {
      writeFileSync(attachFile, `select vdisk file="${vhdx}"\r\ndetach vdisk\r\nexit\r\n`)
      execFileSync('diskpart', ['/s', attachFile], { encoding: 'utf8', windowsHide: true })
    } catch (error) {
      problem ??= error
    }
    try {
      rmSync(folder, { recursive: true, force: true })
    } catch (error) {
      problem ??= error
    }
  }
  if (problem) throw problem
}

describe.runIf(ON)('a virtual card on a real Windows machine', () => {
  it('1. the script as shipped refuses a virtual disk: REFUSED-BUS, exit 3, nothing changed', { timeout: 240_000 }, async () => {
    await withCard('raw', (n) => {
      const before = state(n)
      const r = ps(windowsScript(spec(n)))
      expect(r.code).toBe(3)
      expect(r.out).toContain('REFUSED-BUS')
      expect(state(n)).toEqual(before)
    })
  })

  it('2-4. with the bus list widened, it clears, partitions and formats a used card; the app lists it; the check says ready', { timeout: 240_000 }, async () => {
    await withCard('used', async (n) => {
      const r = ps(widenedScript(n))
      expect(r.code, r.err).toBe(0)
      const markers = ['CLEARED', 'PARTITIONED', 'FORMATTED'].map((m) => r.out.indexOf(m))
      expect(markers.every((i) => i >= 0)).toBe(true)
      expect([...markers].sort((a, b) => a - b)).toEqual(markers)
      const id = spec(n).id

      // (3) The app's own listing: one exFAT partition named ROMS2 with a letter, MBR style.
      const listed = (await listDrives('win32')).filter((d) => d.id === id)
      expect(listed).toHaveLength(1)
      expect(listed[0]!.partitions.map((p) => [p.label, (p.filesystem ?? '').toLowerCase(), /^[A-Z]:\\$/.test(p.mountPath ?? '')])).toEqual([
        ['ROMS2', 'exfat', true]
      ])
      expect(state(n).style).toBe('MBR')

      // (4) The app's check after the format says the card is ready.
      const ready = await checkFormattedCard(id, SIZE, 'ROMS2', ['gba', 'snes'], 'win32', listDrives)
      expect(ready).toEqual({ ok: true, text: 'The card is ready to be the games card.' })
    })
  })

  it('5. a wrong expected size is refused with exit 3 and nothing changed', { timeout: 240_000 }, async () => {
    await withCard('used', (n) => {
      const before = state(n)
      const r = ps(widenedScript(n, SIZE + 1))
      expect(r.code).toBe(3)
      expect(r.out).toContain('REFUSED-SIZE')
      expect(state(n)).toEqual(before)
    })
  })

  it('6. a RAW disk with no partitions works too', { timeout: 240_000 }, async () => {
    await withCard('raw', async (n) => {
      const r = ps(widenedScript(n))
      expect(r.code, r.err).toBe(0)
      expect(r.out).toContain('FORMATTED')
      const after = state(n)
      expect(after.style).toBe('MBR')
      expect(after.partitions).toHaveLength(1)
      const ready = await checkFormattedCard(spec(n).id, SIZE, 'ROMS2', ['gba'], 'win32', listDrives)
      expect(ready.ok).toBe(true)
    })
  })
})
