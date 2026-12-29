/**
 * Per-system commands. Every program runs with fixed arguments through an injectable runner: no shell,
 * no path from a job file used in a shell. Windows and macOS code is UNTESTED on those systems; the
 * commands are checked in tests only as text.
 */
import { execFile } from 'node:child_process'
import { open, constants as fsConstants } from 'node:fs/promises'
import type { Partition } from '../types'
import { isSafePath } from './job'
import { rawDevicePath } from './guard'
import type { DeviceHandle } from './write'

export interface CommandOptions {
  timeout: number
  signal?: AbortSignal
  /** Text written to the program's standard input, then closed. Used only where a program reads its layout from stdin. */
  input?: string
}
export interface CommandResult {
  stdout: string
  stderr: string
}
/** Runs one program with arguments. Rejects on failure; the error may carry stdout, stderr and code. */
export type CommandRunner = (file: string, args: string[], options: CommandOptions) => Promise<CommandResult>

const MAX_OUTPUT = 1024 * 1024

export const runCommand: CommandRunner = (file, args, options) =>
  new Promise((resolvePromise, reject) => {
    const child = execFile(
      file,
      args,
      { timeout: options.timeout, maxBuffer: MAX_OUTPUT, windowsHide: true, signal: options.signal },
      (error, stdout, stderr) => {
        if (error) reject(Object.assign(error, { stdout: String(stdout), stderr: String(stderr) }))
        else resolvePromise({ stdout: String(stdout), stderr: String(stderr) })
      }
    )
    if (options.input !== undefined) child.stdin?.end(options.input)
  })

export interface PrivilegedPaths {
  /** The Electron binary (packaged) or node (development). */
  execPath: string
  helperPath: string
  jobPath: string
}

export interface Launch {
  file: string
  args: string[]
}

/** Quotes a value for AppleScript's double-quoted strings. Only used on paths already checked strictly. */
export function appleScriptQuote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** A value in single quotes for PowerShell. Only ' needs doubling inside a single-quoted string. */
export function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

/** A value in single quotes for sh. */
export function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * The command the app runs to start the helper with administrator rights. Returns null when a path is not
 * safe for the platform (see isSafePath), so nothing is started.
 *
 * Linux: pkexec, then `env ELECTRON_RUN_AS_NODE=1 <exe> <helper> <job>`. Arguments are passed as a list, not a shell.
 * macOS: osascript "do shell script ... with administrator privileges". The paths are shell-quoted, then AppleScript-quoted.
 * Windows: the elevated PowerShell gets a base64 command, so no path ever goes through cmd.exe. The outer script
 * only holds base64 text. The inner script sets ELECTRON_RUN_AS_NODE=1 and runs the helper with single-quoted paths.
 * RunAs cannot pass environment variables, which is why the inner script sets it.
 */
export function privilegedLaunch(platform: NodeJS.Platform, paths: PrivilegedPaths): Launch | null {
  const all = [paths.execPath, paths.helperPath, paths.jobPath]
  if (!all.every((p) => isSafePath(p, platform))) return null
  if (platform === 'linux') {
    return { file: '/usr/bin/pkexec', args: ['/usr/bin/env', 'ELECTRON_RUN_AS_NODE=1', paths.execPath, paths.helperPath, paths.jobPath] }
  }
  if (platform === 'darwin') {
    const shell = `ELECTRON_RUN_AS_NODE=1 ${shQuote(paths.execPath)} ${shQuote(paths.helperPath)} ${shQuote(paths.jobPath)}`
    return {
      file: '/usr/bin/osascript',
      args: ['-e', `do shell script ${appleScriptQuote(shell)} with administrator privileges`]
    }
  }
  if (platform === 'win32') {
    const inner = [
      "$ErrorActionPreference = 'Stop'",
      "$env:ELECTRON_RUN_AS_NODE = '1'",
      `& ${psQuote(paths.execPath)} ${psQuote(paths.helperPath)} ${psQuote(paths.jobPath)}`,
      'exit $LASTEXITCODE'
    ].join('\n')
    const outer = [
      "$ErrorActionPreference = 'Stop'",
      'try {',
      `  $p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-NonInteractive','-WindowStyle','Hidden','-EncodedCommand','${encodePowerShell(inner)}') -Verb RunAs -Wait -PassThru`,
      '  exit $p.ExitCode',
      '} catch {',
      "  Write-Output 'DECLINED'",
      '  exit 1',
      '}'
    ].join('\n')
    return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShell(outer)] }
  }
  return null
}

export function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

/** The Windows disk number is the only value written into a script, and it is checked as an integer first. */
export function clearDiskScript(disk: number, expectedSize: number): string {
  if (!Number.isSafeInteger(disk) || disk < 0 || disk > 999) throw new RangeError('bad disk number')
  if (!Number.isSafeInteger(expectedSize) || expectedSize <= 0) throw new RangeError('bad size')
  return [
    "$ErrorActionPreference = 'Stop'",
    `$d = Get-Disk -Number ${disk}`,
    `if ([uint64]$d.Size -ne ${expectedSize}) { Write-Output 'REFUSED-SIZE'; exit 3 }`,
    "if (@('USB','SD','MMC') -notcontains ([string]$d.BusType)) { Write-Output 'REFUSED-BUS'; exit 3 }",
    'if ($d.IsSystem -or $d.IsBoot) { Write-Output \'REFUSED-SYSTEM\'; exit 3 }',
    // A card left blank by a stopped write is already clear, and Clear-Disk fails on it. Some readers don't support
    // Clear-Disk at all, so diskpart is the second choice, for the same disk number that was just checked.
    "if ([string]$d.PartitionStyle -ne 'RAW') {",
    `  try { Clear-Disk -Number ${disk} -RemoveData -RemoveOEM -Confirm:$false }`,
    '  catch {',
    `    "select disk ${disk}\`nclean\`nexit" | & "$env:SystemRoot\\System32\\diskpart.exe" | Out-Null`,
    "    if ($LASTEXITCODE -ne 0) { throw 'not cleared' }",
    '  }',
    '}',
    "Write-Output 'CLEARED'"
  ].join('\n')
}

/** Removes every drive letter from the card's partitions, so Windows cannot change the card while it is checked. */
export function hideLettersScript(disk: number): string {
  if (!Number.isSafeInteger(disk) || disk < 0 || disk > 999) throw new RangeError('bad disk number')
  return [
    "$ErrorActionPreference = 'Stop'",
    `foreach ($p in @(Get-Partition -DiskNumber ${disk} -ErrorAction SilentlyContinue)) {`,
    '  foreach ($ap in @($p.AccessPaths)) {',
    "    if ($ap -match '^[A-Z]:\\\\$') { Remove-PartitionAccessPath -DiskNumber " + disk + ' -PartitionNumber $p.PartitionNumber -AccessPath $ap }',
    '  }',
    '}',
    "Write-Output 'HIDDEN'"
  ].join('\n')
}

/** Windows: asks for a rescan so the new partitions appear. */
function rescanScript(disk: number): string {
  if (!Number.isSafeInteger(disk) || disk < 0 || disk > 999) throw new RangeError('bad disk number')
  return ["$ErrorActionPreference = 'Stop'", 'Update-HostStorageCache', `Update-Disk -Number ${disk}`, "Write-Output 'RESCANNED'"].join('\n')
}

/** Windows: gives drive letters back to the card's partitions. Used only after both proofs pass; failures are ignored by the caller. */
function assignLettersScript(disk: number): string {
  if (!Number.isSafeInteger(disk) || disk < 0 || disk > 999) throw new RangeError('bad disk number')
  return [
    "$ErrorActionPreference = 'Stop'",
    `foreach ($p in @(Get-Partition -DiskNumber ${disk} -ErrorAction SilentlyContinue)) {`,
    '  if (-not $p.DriveLetter) { try { Add-PartitionAccessPath -DiskNumber ' + disk + ' -PartitionNumber $p.PartitionNumber -AssignDriveLetter } catch { } }',
    '}',
    "Write-Output 'LETTERS'"
  ].join('\n')
}

/**
 * Runs once the card is proven. Windows: rescan, then hide the letters, so they are given out afresh.
 * Linux: asks the kernel to reread the partition table, if partprobe is installed; failures are ignored.
 * macOS: nothing.
 */
export async function afterHeadWrite(platform: NodeJS.Platform, id: string, runner: CommandRunner): Promise<void> {
  if (platform === 'win32') {
    const disk = Number.parseInt(/(\d+)$/.exec(id)?.[1] ?? '', 10)
    await runWindows(runner, rescanScript(disk), { timeout: 60_000 })
    await runWindows(runner, hideLettersScript(disk), { timeout: 60_000 })
    return
  }
  if (platform === 'linux') {
    await runner('/usr/sbin/partprobe', [id], { timeout: 60_000 }).catch(() => undefined)
  }
}

/** Runs after both proofs pass. Windows: gives the letters back, best effort. Other systems: nothing. */
export async function afterProof(platform: NodeJS.Platform, id: string, runner: CommandRunner): Promise<void> {
  if (platform !== 'win32') return
  const disk = Number.parseInt(/(\d+)$/.exec(id)?.[1] ?? '', 10)
  await runWindows(runner, assignLettersScript(disk), { timeout: 60_000 })
}

export interface PrepareResult {
  ok: boolean
  /** True when a command that may change the card was started. */
  touched: boolean
}

/**
 * Makes the card free to write: Linux unmounts its partitions (the O_EXCL open later confirms it), macOS unmounts
 * the disk, Windows clears it. Called only by the helper, after checkFlash has passed.
 */
export async function prepareCard(
  platform: NodeJS.Platform,
  card: { id: string; expectedSize: number; partitions: Partition[] },
  runner: CommandRunner
): Promise<PrepareResult> {
  const opts = { timeout: 60_000 }
  try {
    // Unmounting changes no data, so it leaves the card untouched. Only Clear-Disk does.
    if (platform === 'linux') {
      for (const part of card.partitions) {
        if (!part.mountPath) continue
        await runner('/usr/bin/umount', [part.mountPath], opts)
      }
      return { ok: true, touched: false }
    }
    if (platform === 'darwin') {
      await runner('/usr/sbin/diskutil', ['unmountDisk', 'force', card.id], opts)
      return { ok: true, touched: false }
    }
    if (platform === 'win32') {
      const disk = Number.parseInt(/(\d+)$/.exec(card.id)?.[1] ?? '', 10)
      const out = await runWindows(runner, clearDiskScript(disk, card.expectedSize), opts)
      const cleared = /CLEARED/.test(out.stdout)
      return { ok: cleared, touched: cleared }
    }
    return { ok: false, touched: false }
  } catch (error) {
    // A refusal from the Windows script (exit 3, REFUSED-*) changes nothing. Any other failure may have.
    if (platform !== 'win32') return { ok: false, touched: false }
    const out = String((error as { stdout?: unknown }).stdout ?? '')
    return { ok: false, touched: !/REFUSED-/.test(out) }
  }
}

/** Windows only: hides the card's drive letters after the write. Other systems do nothing. */
export async function hideCardLetters(platform: NodeJS.Platform, id: string, runner: CommandRunner): Promise<void> {
  if (platform !== 'win32') return
  const disk = Number.parseInt(/(\d+)$/.exec(id)?.[1] ?? '', 10)
  await runWindows(runner, hideLettersScript(disk), { timeout: 60_000 })
}

export async function runWindows(runner: CommandRunner, script: string, opts: CommandOptions): Promise<CommandResult> {
  return runner('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShell(script)], opts)
}

/**
 * Opens the card for writing. Linux uses O_EXCL, which fails while anything is still mounted on it.
 * macOS writes to the raw disk. Windows writes to \\.\PHYSICALDRIVEn.
 */
export async function openCard(platform: NodeJS.Platform, id: string, purpose: 'write' | 'read'): Promise<DeviceHandle> {
  const target = rawDevicePath(id, platform)
  if (purpose === 'read') return (await open(target, 'r')) as unknown as DeviceHandle
  const flags = platform === 'linux' ? fsConstants.O_RDWR | fsConstants.O_EXCL : 'r+'
  return (await open(target, flags)) as unknown as DeviceHandle
}
