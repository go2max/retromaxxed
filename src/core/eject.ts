import { execFile } from 'node:child_process'
import { checkDrive } from './safety'
import type { Drive, EjectOutcome } from './types'

/** Longest any one system command may run. */
const TIMEOUT_MS = 30_000
/** How long the Windows script keeps checking that the volumes have gone. */
const WINDOWS_POLL_MS = 10_000
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024

const MAC_DISK = /^\/dev\/disk\d{1,3}$/
const LINUX_DISK = /^\/dev\/(sd[a-z]{1,3}|mmcblk\d{1,3}|nvme\d{1,2}n\d{1,2}|vd[a-z]{1,3})$/
const LINUX_PARTITION = /^\/dev\/(sd[a-z]{1,3}\d{1,3}|mmcblk\d{1,3}p\d{1,3}|nvme\d{1,2}n\d{1,2}p\d{1,3}|vd[a-z]{1,3}\d{1,3})$/
/** \\.\PHYSICALDRIVE<n>, where n is the disk number. */
const WINDOWS_DISK = /^\\\\\.\\PHYSICALDRIVE(\d{1,3})$/

const MAC_IN_USE = /in use|couldn['’]t be unmounted/i
/** Wait before the one retry when a Mac says the card is in use. */
const MAC_RETRY_MS = 5_000

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))
const LINUX_IN_USE = /target is busy/i

/** What a command returned. `text` holds stdout, stderr and the error message, so the words can be searched. */
export interface CommandResult {
  stdout: string
  stderr: string
}

/**
 * Runs a program with its arguments. Never goes through a shell. Rejects when the program fails;
 * the error may carry `stdout` and `stderr`. The real one is the default.
 */
export type CommandRunner = (file: string, args: string[], options: { timeout: number }) => Promise<CommandResult>

const runCommand: CommandRunner = (file, args, options) =>
  new Promise((resolvePromise, reject) => {
    execFile(
      file,
      args,
      { timeout: options.timeout, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) reject(Object.assign(error, { stdout, stderr }))
        else resolvePromise({ stdout: String(stdout), stderr: String(stderr) })
      }
    )
  })

interface Ran {
  ok: boolean
  stdout: string
  /** stdout, stderr and the error message together. */
  text: string
  timedOut: boolean
}

async function run(runner: CommandRunner, file: string, args: string[]): Promise<Ran> {
  try {
    const result = await runner(file, args, { timeout: TIMEOUT_MS })
    const stdout = String(result.stdout ?? '')
    const stderr = String(result.stderr ?? '')
    return { ok: true, stdout, text: `${stdout}\n${stderr}`, timedOut: false }
  } catch (error) {
    const e = error as { stdout?: unknown; stderr?: unknown; message?: unknown; code?: unknown; killed?: unknown }
    const stdout = typeof e.stdout === 'string' ? e.stdout : ''
    const text = [e.stdout, e.stderr, e.message].filter((s): s is string => typeof s === 'string').join('\n')
    return { ok: false, stdout, text, timedOut: e.killed === true || e.code === 'ETIMEDOUT' }
  }
}

const FAILED: EjectOutcome = { status: 'failed' }
const IN_USE: EjectOutcome = { status: 'in-use' }
const DONE: EjectOutcome = { status: 'done' }

/**
 * Asks the computer to finish writing and let go of the card, so it can be pulled out safely.
 * Refuses anything that fails checkDrive, and any id that doesn't match the strict pattern for the system.
 * `beforeUnmount` (for example the leftover clean) runs once the card is checked, before anything is unmounted.
 */
export async function ejectDrive(
  drive: Drive,
  platform: NodeJS.Platform = process.platform,
  runner: CommandRunner = runCommand,
  beforeUnmount?: () => Promise<void>,
  pause: (ms: number) => Promise<void> = sleep
): Promise<EjectOutcome> {
  if (!checkDrive(drive).ok) return FAILED
  if (drive.id === 'sample') return DONE
  // Runs first, while the card is still mounted. A failure there never stops the eject.
  if (beforeUnmount) await beforeUnmount().catch(() => {})
  switch (platform) {
    case 'darwin':
      return ejectMac(drive.id, runner, pause)
    case 'linux':
      return ejectLinux(drive.id, runner)
    case 'win32':
      return ejectWindows(drive.id, runner)
    default:
      return FAILED
  }
}

// ---- macOS ----

/** Plain words for the person when a Mac says the card is in use: the step that most often helps. */
export const MAC_IN_USE_HINT =
  'Close any Finder window that shows the card, then try again. If it still will not eject, wait a minute: Spotlight may be reading the card.'

/**
 * Asks macOS to eject. If something is using the card, waits 5 seconds and asks once more. It never forces an
 * unmount: a card that is still in use stays mounted and the person is told to close what uses it.
 */
async function ejectMac(id: string, runner: CommandRunner, pause: (ms: number) => Promise<void>): Promise<EjectOutcome> {
  if (!MAC_DISK.test(id)) return FAILED
  let result = await run(runner, '/usr/sbin/diskutil', ['eject', id])
  if (!result.timedOut && MAC_IN_USE.test(result.text)) {
    await pause(MAC_RETRY_MS)
    result = await run(runner, '/usr/sbin/diskutil', ['eject', id])
  }
  if (result.timedOut) return FAILED
  if (MAC_IN_USE.test(result.text)) return IN_USE
  if (!result.ok) return FAILED
  // diskutil said it worked. Check the mount table before saying so: no volume of this disk may still be listed.
  const mounts = await run(runner, '/sbin/mount', [])
  if (!mounts.ok || mounts.timedOut) return FAILED
  const stillMounted = new RegExp(`^${id}s\\d+ on `, 'm').test(mounts.stdout)
  return stillMounted ? FAILED : DONE
}

// ---- Linux ----

async function ejectLinux(id: string, runner: CommandRunner): Promise<EjectOutcome> {
  if (!LINUX_DISK.test(id)) return FAILED

  const listing = await run(runner, 'lsblk', ['--json', '--output', 'PATH,TYPE,MOUNTPOINTS', id])
  if (!listing.ok) return FAILED
  const partitions = mountedPartitions(listing.stdout, id)
  if (partitions === null) return FAILED

  for (const partition of partitions) {
    const unmount = await run(runner, 'udisksctl', ['unmount', '-b', partition])
    if (unmount.timedOut) return FAILED
    if (!unmount.ok) return LINUX_IN_USE.test(unmount.text) ? IN_USE : FAILED
  }

  // udisksctl said every unmount worked. Look again: nothing on this disk may still be mounted.
  const after = await run(runner, 'lsblk', ['--json', '--output', 'PATH,TYPE,MOUNTPOINTS', id])
  if (!after.ok || after.timedOut) return FAILED
  const still = mountedPartitions(after.stdout, id)
  if (still === null || still.length > 0) return FAILED

  // Every partition is confirmed unmounted. If the power-off fails, the card is still safe to remove.
  await run(runner, 'udisksctl', ['power-off', '-b', id])
  return DONE
}

interface LsblkNode {
  path?: unknown
  mountpoints?: unknown
  children?: unknown
}

/**
 * The mounted partitions under this disk, from lsblk's JSON. Returns null if any mounted device has a
 * name outside the strict pattern, so nothing unexpected is unmounted.
 */
export function mountedPartitions(json: string, diskId: string): string[] | null {
  let tree: unknown
  try {
    tree = JSON.parse(json)
  } catch {
    return null
  }
  const roots = (tree as { blockdevices?: unknown })?.blockdevices
  if (!Array.isArray(roots)) return null

  const found: string[] = []
  let valid = true
  const visit = (node: LsblkNode, isDisk: boolean) => {
    const path = typeof node.path === 'string' ? node.path : ''
    if (!isDisk) {
      const mounted = Array.isArray(node.mountpoints) && node.mountpoints.some((m) => typeof m === 'string' && m !== '')
      if (mounted) {
        if (LINUX_PARTITION.test(path)) found.push(path)
        else valid = false
      }
    }
    if (Array.isArray(node.children)) for (const child of node.children as LsblkNode[]) visit(child, false)
  }
  for (const root of roots as LsblkNode[]) {
    if (root.path === diskId) visit(root, true)
  }
  return valid ? found : null
}

// ---- Windows ----

async function ejectWindows(id: string, runner: CommandRunner): Promise<EjectOutcome> {
  const match = WINDOWS_DISK.exec(id)
  if (!match) return FAILED
  // Only the disk number goes into the script, as an integer.
  const number = Number.parseInt(match[1]!, 10)
  const encoded = Buffer.from(windowsEjectScript(number), 'utf16le').toString('base64')
  const result = await run(runner, 'powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded])
  if (!result.ok || result.timedOut) return FAILED
  if (/\bIN-USE\b/.test(result.stdout)) return IN_USE
  if (/\bEJECTED\b/.test(result.stdout)) return DONE
  return FAILED
}

/**
 * Finds the drive letters of disk `number`, asks Windows to eject each one, then waits up to ten seconds
 * for them to go. Prints EJECTED, IN-USE, or NO-VOLUMES.
 */
function windowsEjectScript(number: number): string {
  return `
$ErrorActionPreference = 'Stop'
$number = ${number}
$letters = @(Get-Partition -DiskNumber $number -ErrorAction SilentlyContinue | Where-Object { [int]$_.DriveLetter -ne 0 } | ForEach-Object { [string]$_.DriveLetter })
if ($letters.Count -eq 0) { Write-Output 'NO-VOLUMES'; exit 0 }
$shell = New-Object -ComObject Shell.Application
$folder = $shell.NameSpace(17)
foreach ($letter in $letters) {
  $item = $folder.ParseName($letter + ':')
  if ($item) { $item.InvokeVerb('Eject') | Out-Null }
}
function Test-Ready([string]$letter) {
  try { return ([System.IO.DriveInfo]($letter + ':')).IsReady } catch { return $false }
}
$deadline = (Get-Date).AddSeconds(${WINDOWS_POLL_MS / 1000})
$busy = @()
do {
  $busy = @($letters | Where-Object { Test-Ready $_ })
  if ($busy.Count -eq 0) { break }
  Start-Sleep -Milliseconds 500
} while ((Get-Date) -lt $deadline)
if ($busy.Count -gt 0) { Write-Output 'IN-USE' } else { Write-Output 'EJECTED' }
`
}
