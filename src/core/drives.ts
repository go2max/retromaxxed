import { cardDisplayName } from './card-name'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Drive, Partition } from './types'

const run = promisify(execFile)
const OPTIONS = { timeout: 20_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }

/** Lists every drive the computer reports. Callers must pass each one through checkDrive() before using it. */
export async function listDrives(platform: NodeJS.Platform = process.platform): Promise<Drive[]> {
  const drives = await listByPlatform(platform)
  // A reader's generic name ("MassStorageClass") is replaced for every screen. The computer's own name stays in deviceName.
  return drives.map((d) => ({ ...d, name: cardDisplayName(d), deviceName: d.name }))
}

async function listByPlatform(platform: NodeJS.Platform): Promise<Drive[]> {
  if (platform === 'win32') return listWindows()
  if (platform === 'darwin') return listMac()
  if (platform === 'linux') return listLinux()
  return []
}

// ---- Linux ----

interface LsblkDevice {
  name: string
  path: string
  size: number | null
  type: string
  rm: boolean
  hotplug: boolean
  tran: string | null
  model: string | null
  label: string | null
  fstype: string | null
  uuid?: string | null
  mountpoints?: (string | null)[]
  children?: LsblkDevice[]
}

async function listLinux(): Promise<Drive[]> {
  const columns = 'NAME,PATH,SIZE,TYPE,RM,HOTPLUG,TRAN,MODEL,LABEL,FSTYPE,MOUNTPOINTS,UUID'
  const { stdout } = await run('lsblk', ['--json', '--bytes', '--output', columns], OPTIONS)
  return parseLsblk(stdout)
}

export function parseLsblk(json: string): Drive[] {
  const devices = (JSON.parse(json) as { blockdevices: LsblkDevice[] }).blockdevices
  return devices
    .filter((d) => d.type === 'disk')
    .map((d) => {
      const mounts = everyMount(d)
      return {
        id: d.path,
        name: d.model?.trim() || 'SD card',
        size: d.size,
        bus: d.tran ?? (d.name.startsWith('mmcblk') ? 'mmc' : null),
        removable: d.rm || d.hotplug,
        system: mounts.some((m) => ['/', '/home', '/usr', '/var', '[SWAP]'].includes(m) || m.startsWith('/boot')),
        partitions: (d.children?.length ? d.children : [d]).map((p): Partition => ({
          label: p.label,
          filesystem: p.fstype,
          size: p.size,
          mountPath: p.mountpoints?.find((m): m is string => !!m && m !== '[SWAP]') ?? null,
          device: p.path,
          volumeId: p.uuid && p.uuid.trim() !== '' ? p.uuid.trim() : null
        }))
      }
    })
}

/** Includes mounts inside encrypted or LVM volumes, which sit several levels down. */
function everyMount(device: LsblkDevice): string[] {
  const own = (device.mountpoints ?? []).filter((m): m is string => !!m)
  return [...own, ...(device.children ?? []).flatMap(everyMount)]
}

// ---- Windows ----

interface WindowsDisk {
  number: number
  name: string | null
  bus: string | null
  size: number | null
  system: boolean
  partitions: { letter: string | null; label: string | null; filesystem: string | null; size: number | null; serial?: string | null }[]
}

const WINDOWS_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
# The file system's serial number per drive letter. A failed query leaves the list empty: those cards are weak, not an error.
$serials = @{}
try { Get-CimInstance -ClassName Win32_LogicalDisk -ErrorAction Stop | ForEach-Object { $serials[[string]$_.DeviceID] = [string]$_.VolumeSerialNumber } } catch {}
$disks = @(Get-Disk | ForEach-Object {
  $disk = $_
  $parts = @(Get-Partition -DiskNumber $disk.Number -ErrorAction SilentlyContinue | ForEach-Object {
    $volume = $_ | Get-Volume -ErrorAction SilentlyContinue
    $letter = if ([int]$_.DriveLetter -ne 0) { [string]$_.DriveLetter } else { $null }
    $serial = if ($letter) { $serials[($letter + ':')] } else { $null }
    @{ letter = $letter; label = $volume.FileSystemLabel; filesystem = $volume.FileSystem; size = $_.Size; serial = $serial }
  })
  @{ number = $disk.Number; name = $disk.FriendlyName; bus = [string]$disk.BusType; size = $disk.Size
     system = [bool]($disk.IsBoot -or $disk.IsSystem); partitions = $parts }
})
ConvertTo-Json -InputObject $disks -Depth 5 -Compress
`

async function listWindows(): Promise<Drive[]> {
  const encoded = Buffer.from(WINDOWS_SCRIPT, 'utf16le').toString('base64')
  const { stdout } = await run(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    OPTIONS
  )
  return parseWindows(stdout)
}

export function parseWindows(json: string): Drive[] {
  const systemLetter = (process.env.SystemDrive ?? 'C:').charAt(0).toUpperCase()
  return (JSON.parse(json) as WindowsDisk[]).map((d) => ({
    id: `\\\\.\\PHYSICALDRIVE${d.number}`,
    name: d.name?.trim() || 'SD card',
    size: d.size,
    bus: d.bus,
    // Windows has no single "removable" answer here, so we use how the drive is connected.
    removable: d.bus ? ['USB', 'SD', 'MMC'].includes(d.bus.toUpperCase()) : null,
    system: d.system || d.partitions.some((p) => p.letter?.toUpperCase() === systemLetter),
    partitions: d.partitions.map((p) => ({
      label: p.label || null,
      filesystem: p.filesystem || null,
      size: p.size,
      mountPath: p.letter ? `${p.letter}:\\` : null,
      // The file system's serial number (Win32_LogicalDisk, same call). Not the volume GUID: that stays with the reader,
      // so a swapped card would look the same. Missing or empty: the card is weak.
      ...(p.serial && p.serial.trim() !== '' ? { volumeId: `serial:${p.serial.trim()}` } : {})
    }))
  }))
}

// ---- macOS ----

interface MacList {
  AllDisksAndPartitions: {
    DeviceIdentifier: string
    Size?: number
    VolumeName?: string
    MountPoint?: string
    Content?: string
    Partitions?: { DeviceIdentifier?: string; VolumeName?: string; MountPoint?: string; Content?: string; Size?: number }[]
  }[]
}

export interface MacInfo {
  DeviceIdentifier: string
  Internal?: boolean
  RemovableMedia?: boolean
  BusProtocol?: string
  MediaName?: string
  /** Only for a partition: the short name of its format, such as "exfat" or "msdos". */
  FilesystemType?: string
  /** Only for a partition: the full name of its format, such as "MS-DOS FAT32". */
  FilesystemName?: string
  /** Only for a volume: the volume's own id (exFAT and FAT volumes have one made from their serial). Apple's diskutil info key. */
  VolumeUUID?: string
  /** Only for a partition: the partition's id from its table, used when the volume has none. */
  PartitionUUID?: string
}

/**
 * A partition's format in the words the rest of the app uses. diskutil's list only gives the partition TYPE, and exFAT
 * and NTFS share one ("Windows_NTFS"), so an exFAT card looked like NTFS. The format itself comes from `diskutil info`.
 * When that doesn't say, only types with one meaning are named. "Windows_NTFS" alone is "can't tell", never a guess.
 */
export function macFormat(content: string | undefined, info: MacInfo | undefined): string | null {
  const type = info?.FilesystemType?.toLowerCase() ?? ''
  const name = info?.FilesystemName?.toLowerCase() ?? ''
  if (type === 'exfat') return 'exFAT'
  if (type === 'ntfs') return 'NTFS'
  if (type === 'msdos') return /fat16|fat12/.test(name) ? 'FAT16' : /fat32/.test(name) ? 'FAT32' : 'FAT'
  if (type !== '') return info?.FilesystemName || type
  if (!content || content === 'Windows_NTFS') return null
  if (/^(DOS|Windows)_FAT_32$/.test(content)) return 'FAT32'
  if (/^(DOS|Windows)_FAT_1[26]$/.test(content)) return 'FAT16'
  if (/^Linux/.test(content)) return 'Linux'
  return content
}

async function plistToJson<T>(args: string[]): Promise<T> {
  const { stdout } = await run('/usr/sbin/diskutil', args, OPTIONS)
  return new Promise((resolve, reject) => {
    const child = execFile('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], OPTIONS, (error, out) => {
      if (error) return reject(error)
      try {
        resolve(JSON.parse(out) as T)
      } catch (cause) {
        reject(cause as Error)
      }
    })
    child.stdin?.end(stdout)
  })
}

/** "physical" leaves out disk images and the virtual disks macOS itself runs from. One disk's name is for the check on a real Mac. */
export async function listMac(which = 'physical'): Promise<Drive[]> {
  const list = await plistToJson<MacList>(['list', '-plist', which])
  // The Mac's own disk is never offered, so its partitions are not asked about.
  const asked = list.AllDisksAndPartitions.flatMap((d) => [
    d.DeviceIdentifier,
    ...(d.DeviceIdentifier === 'disk0' ? [] : (d.Partitions ?? []).flatMap((p) => (p.DeviceIdentifier ? [p.DeviceIdentifier] : [])))
  ])
  const infos = await Promise.all(
    asked.map((id) => plistToJson<MacInfo>(['info', '-plist', id]).catch((): MacInfo => ({ DeviceIdentifier: id })))
  )
  return parseMac(list, infos)
}

/** The volume id of a partition from its info: VolumeUUID, else PartitionUUID. Nothing when neither is there (the card is weak). */
function volumeIdPart(info: MacInfo | undefined): { volumeId?: string } {
  const id = (info?.VolumeUUID || info?.PartitionUUID || '').trim()
  return id === '' ? {} : { volumeId: id }
}

export function parseMac(list: MacList, infos: MacInfo[]): Drive[] {
  return list.AllDisksAndPartitions.map((d) => {
    const info = infos.find((i) => i.DeviceIdentifier === d.DeviceIdentifier)
    const parts = d.Partitions?.length ? d.Partitions : [d]
    const holdsSystem = parts.some((p) => p.MountPoint === '/' || p.Content === 'Apple_APFS')
    return {
      id: `/dev/${d.DeviceIdentifier}`,
      name: info?.MediaName?.trim() || 'SD card',
      size: d.Size ?? null,
      bus: info?.BusProtocol ?? null,
      // Some Macs' built-in SD slots count as "internal", so removable media is accepted too.
      removable: info ? info.RemovableMedia === true || info.Internal === false : null,
      // disk0 is always the Mac's own. APFS is Apple's own format, never a handheld's.
      system: d.DeviceIdentifier === 'disk0' || holdsSystem,
      partitions: parts.map((p) => ({
        label: p.VolumeName || null,
        filesystem: macFormat(p.Content, infos.find((i) => i.DeviceIdentifier === p.DeviceIdentifier)),
        size: p.Size ?? null,
        mountPath: p.MountPoint || null,
        // The volume's id from the same `diskutil info` call as its format (no extra command). Missing: the card is weak.
        ...volumeIdPart(infos.find((i) => i.DeviceIdentifier === p.DeviceIdentifier)),
        // The identifier the computer's own check is given (see system-check.ts). Only from this listing.
        device: p.DeviceIdentifier ? `/dev/${p.DeviceIdentifier}` : null
      }))
    }
  })
}
