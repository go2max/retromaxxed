/** Shared checks for the flashing code. Nothing here touches a drive. */
import { posix, win32 } from 'node:path'

/** Strict id patterns, the same ones eject.ts uses. A drive id that does not match is never used. */
const MAC_DISK = /^\/dev\/disk\d{1,3}$/
const LINUX_DISK = /^\/dev\/(sd[a-z]{1,3}|mmcblk\d{1,3}|nvme\d{1,2}n\d{1,2}|vd[a-z]{1,3})$/
const WINDOWS_DISK = /^\\\\\.\\PHYSICALDRIVE(\d{1,3})$/

export function isValidDriveId(id: string, platform: NodeJS.Platform): boolean {
  if (platform === 'darwin') return MAC_DISK.test(id)
  if (platform === 'linux') return LINUX_DISK.test(id)
  if (platform === 'win32') return WINDOWS_DISK.test(id)
  return false
}

/** The Windows disk number inside \\.\PHYSICALDRIVEn, or null. */
export function windowsDiskNumber(id: string): number | null {
  const match = WINDOWS_DISK.exec(id)
  return match ? Number.parseInt(match[1]!, 10) : null
}

/** The raw device macOS writes to fastest: /dev/diskN becomes /dev/rdiskN. */
export function rawDevicePath(id: string, platform: NodeJS.Platform): string {
  if (platform === 'darwin') return id.replace(/^\/dev\/disk/, '/dev/rdisk')
  return id
}

function pathLib(platform: NodeJS.Platform) {
  return platform === 'win32' ? win32 : posix
}

/** Windows and macOS file names ignore case by default, so compare them without it. */
function fold(value: string, platform: NodeJS.Platform): string {
  return platform === 'win32' || platform === 'darwin' ? value.toLowerCase() : value
}

/** True when `child` is `parent` or lies inside it. Works on the paths as given, never touches the disk. */
export function isInside(child: string, parent: string, platform: NodeJS.Platform): boolean {
  const lib = pathLib(platform)
  let a = fold(lib.normalize(child), platform)
  let b = fold(lib.normalize(parent), platform)
  if (b.length === 0) return false
  if (!b.endsWith(lib.sep)) b += lib.sep
  if (!a.endsWith(lib.sep)) a += lib.sep
  return a === b || a.startsWith(b)
}

/** Two paths that are the same place, ignoring case where the system does. */
export function samePath(a: string, b: string, platform: NodeJS.Platform): boolean {
  const lib = pathLib(platform)
  const trim = (value: string) => fold(lib.normalize(value).replace(/[\\/]+$/, ''), platform)
  return trim(a) === trim(b)
}
