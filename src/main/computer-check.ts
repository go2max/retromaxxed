/**
 * The main-process part of "Check this computer". It only looks: disk space, folder access, battery and the
 * unpacker. Nothing is created, written or deleted here. Each look has a time limit, so a slow or missing network
 * disk gives "couldn't tell" instead of freezing the check. The busy flag is never taken.
 */
import { execFile } from 'node:child_process'
import { constants as fsConstants } from 'node:fs'
import { access, stat, statfs } from 'node:fs/promises'
import { dirname, parse, resolve } from 'node:path'
import { powerMonitor } from 'electron'
import { defaultSevenZipPath } from '../core/os-image'
import { gamesPartitions } from '../core/scan'
import type { Drive } from '../core/types'
import {
  decide,
  ESTIMATE_SYSTEM_BYTES,
  LOOK_LIMIT_MS,
  needFor,
  withLimit,
  type CheckResult,
  type Facts,
  type FolderFact,
  type Need,
  type PendingKey,
  type Purpose
} from '../core/computer-check'

export interface CheckInputs {
  /** The folder for the copy of the old card, or null when not chosen. */
  copyFolder: string | null
  /** True when the copy is finished: it needs no space. */
  copyDone: boolean
  /** The copy's size when it has been planned (exact bytes). Null: the used space on the old card is measured. */
  copyPlanned: number | null
  /** Measures the used space of the old card's games partitions. Null when it can't be read. Slow on a big card. */
  usedGames: () => Promise<number | null>
  /** Test hooks: where the unpacker is, and how it is run. The app uses the bundled program. */
  unpackerPath?: string
  runUnpacker?: UnpackerRunner
  /** Downloads. Where the system download goes. */
  downloadFolder: string
  /** The folder where an archive is unpacked. */
  unpackFolder: string
  /**
   * True when a system image has already been chosen and checked. Its download and its unpacked copy are already on
   * this computer, so they need no more space here. The space they took is already out of the free number.
   */
  imageHere: boolean
}

type StatLook = { ok: true; dev: number; exact: boolean; path: string } | { ok: false; gaveUp: boolean }

/**
 * The nearest folder that exists, for a folder that may not be made yet. `exact` says whether it is the folder itself.
 * A look that fails with anything other than "not there" gives up, so the answer is "couldn't tell".
 */
async function existingAncestor(target: string): Promise<{ path: string; dev: number; exact: boolean; root: string } | null> {
  let current = resolve(target)
  for (let depth = 0; depth < 64; depth++) {
    const look = await withLimit<StatLook>(
      () =>
        stat(current).then(
          (st) => (st.isDirectory() ? { ok: true, dev: st.dev, exact: depth === 0, path: current } : { ok: false, gaveUp: false }),
          (e: NodeJS.ErrnoException) => ({ ok: false, gaveUp: e.code !== 'ENOENT' && e.code !== 'ENOTDIR' })
        ),
      { ok: false, gaveUp: true }
    )
    if (look.ok) return { path: look.path, dev: look.dev, exact: look.exact, root: parse(current).root.toUpperCase() }
    if (look.gaveUp) return null
    const parent = dirname(current)
    if (parent === current) return null
    current = parent
  }
  return null
}

/**
 * One folder's facts. The disk key is the device number, and on Windows the drive letter as well, so two folders on
 * one disk get the same key and their free space is counted once.
 */
export async function lookFolder(purpose: Purpose, target: string | null): Promise<FolderFact> {
  if (target === null) return { purpose, chosen: false, disk: null, freeBytes: null, writable: null }
  const found = await existingAncestor(target)
  if (!found) return { purpose, chosen: true, disk: null, freeBytes: null, writable: null }
  const disk = process.platform === 'win32' ? `${found.dev}|${found.root}` : `${found.dev}`
  const freeBytes = await withLimit<number | null>(async () => {
    const s = await statfs(found.path)
    return Number(s.bavail) * Number(s.bsize)
  }, null)
  // Access checks only. Nothing is created: a folder that doesn't exist yet is checked by the folder it would sit in.
  const writable = await withLimit<boolean | null>(
    () =>
      access(found.path, fsConstants.W_OK).then(
        () => true,
        (e: NodeJS.ErrnoException) => (e.code === 'EACCES' || e.code === 'EPERM' || e.code === 'EROFS' ? false : null)
      ),
    null
  )
  return { purpose, chosen: true, disk, freeBytes, writable }
}

/** Battery power, from Electron. A desktop computer never reports being on battery, so it is never asked. */
export function lookPower(): 'battery' | 'mains' | null {
  try {
    return powerMonitor.isOnBatteryPower() ? 'battery' : 'mains'
  } catch {
    return null
  }
}

/**
 * The unpacker: is the bundled 7za there, and does it start? `7za i` only lists the formats it knows, so it changes
 * nothing. A run that doesn't answer in time is "couldn't tell", not "doesn't start".
 */
/** Runs the unpacker once, `i` only. True: it started. False: it exited with an error. Null: it didn't answer in time. */
export type UnpackerRunner = (path: string) => Promise<boolean | null>

export function runUnpacker(path: string): Promise<boolean | null> {
  return new Promise<boolean | null>((resolveRun) => {
    execFile(path, ['i'], { timeout: LOOK_LIMIT_MS, windowsHide: true, maxBuffer: 1024 * 1024 }, (error) => {
      if (!error) resolveRun(true)
      else resolveRun(error.killed ? null : false)
    })
  })
}

/** Tests pass their own path and runner. The app uses the bundled 7za and the real runner. */
export async function lookUnpacker(options: { path?: string; run?: UnpackerRunner } = {}): Promise<Facts['unpacker']> {
  const path = options.path ?? defaultSevenZipPath()
  const run = options.run ?? runUnpacker
  const found = await withLimit<boolean | null>(
    () => access(path, fsConstants.F_OK).then(() => true, (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? false : null)),
    null
  )
  if (found !== true) return { found, starts: null }
  // npm can drop the execute bit. The app sets it itself before using the program (see os-image.ts), so this is
  // fine. This check must not create files, so it doesn't run the copy.
  const runnable = await withLimit<boolean | null>(
    () => access(path, fsConstants.X_OK).then(() => true, () => false),
    null
  )
  if (runnable !== true) return { found: true, starts: null, setup: true }
  const starts = await withLimit<boolean | null>(() => run(path), null, LOOK_LIMIT_MS + 1000)
  return { found: true, starts }
}

/**
 * Used space on the old card's games partitions, added up: blocks minus free blocks, on each mount. This is what the
 * copy would take at most, so it is an estimate. Null when there is no games partition or one can't be read.
 */
export async function lookUsedGames(drive: Drive | null): Promise<number | null> {
  if (!drive) return null
  const parts = gamesPartitions(drive)
  if (parts.length === 0) return null
  let total = 0
  for (const p of parts) {
    const used = await withLimit<number | null>(async () => {
      const s = await statfs(p.mountPath!)
      return (Number(s.blocks) - Number(s.bfree)) * Number(s.bsize)
    }, null)
    if (used === null) return null
    total += used
  }
  return total
}

/**
 * Looks at the computer and reports. Every look runs at once. `onUpdate` is called at once with what is known (the
 * rest says "Looking…") and again each time a look answers, so a slow look (a size count, the unpacker) never holds up
 * the rest. Takes no busy flag and changes nothing. Resolves with the final result.
 */
export function checkThisComputer(inputs: CheckInputs, onUpdate: (r: CheckResult) => void = () => undefined): Promise<CheckResult> {
  const folders: FolderFact[] = [
    { purpose: 'copy', chosen: inputs.copyFolder !== null, disk: null, freeBytes: null, writable: null },
    { purpose: 'download', chosen: true, disk: null, freeBytes: null, writable: null },
    { purpose: 'unpack', chosen: true, disk: null, freeBytes: null, writable: null }
  ]
  const pending = new Set<PendingKey>()
  const needs: Need[] = []
  let unpacker: Facts['unpacker'] = { found: null, starts: null }
  let power: Facts['power'] = null
  let copyNeed: Need
  if (inputs.copyDone) copyNeed = { purpose: 'copy', bytes: 0, known: true }
  else if (inputs.copyPlanned !== null) copyNeed = { purpose: 'copy', bytes: inputs.copyPlanned, known: true }
  else copyNeed = { purpose: 'copy', bytes: null, known: false }
  needs.push(copyNeed)
  needs.push(inputs.imageHere ? { purpose: 'download', bytes: 0, known: true } : needFor('download', ESTIMATE_SYSTEM_BYTES, false))
  needs.push(inputs.imageHere ? { purpose: 'unpack', bytes: 0, known: true } : needFor('unpack', ESTIMATE_SYSTEM_BYTES, false))

  const current = (): CheckResult => {
    const pendingNow = [...pending]
    return decide({ folders: [...folders], needs: [...needs], power, unpacker, pending: pendingNow })
  }
  const pendingOf = (key: PendingKey) => pending.add(key)
  const done = (key: PendingKey) => {
    pending.delete(key)
    onUpdate(current())
  }

  // Folders: a folder not chosen has no look.
  const purposes: Purpose[] = ['copy', 'download', 'unpack']
  const targets: (string | null)[] = [inputs.copyFolder, inputs.downloadFolder, inputs.unpackFolder]
  const looks: Promise<void>[] = []
  purposes.forEach((purpose, i) => {
    if (targets[i] === null) return
    const key: PendingKey = `folder:${purpose}`
    pendingOf(key)
    looks.push(
      lookFolder(purpose, targets[i]!).then((fact) => {
        folders[i] = fact
        done(key)
      })
    )
  })
  if (!inputs.copyDone && inputs.copyPlanned === null) {
    pendingOf('size:copy')
    looks.push(
      withLimit<number | null>(() => inputs.usedGames(), null, LOOK_LIMIT_MS * 3).then((bytes) => {
        needs[0] = { purpose: 'copy', bytes: bytes === null ? null : bytes, known: bytes !== null }
        done('size:copy')
      })
    )
  }
  pendingOf('power')
  power = lookPower()
  pending.delete('power')
  pendingOf('unpacker')
  looks.push(
    lookUnpacker({ path: inputs.unpackerPath, run: inputs.runUnpacker }).then((u) => {
      unpacker = u
      done('unpacker')
    })
  )

  onUpdate(current())
  return Promise.all(looks).then(() => {
    const final = decide({ folders, needs, power, unpacker })
    onUpdate(final)
    return final
  })
}
