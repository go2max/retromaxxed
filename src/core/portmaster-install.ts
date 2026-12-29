/**
 * "Add port zips to PortMaster". Copies port zips the person already has into tools/PortMaster/autoinstall, so the
 * menu can install them with Wi-Fi off. Then removes the Mac "._" leftovers that sit next to the zips just copied.
 *
 * This file decides and checks. Copies and set-asides go through changes.ts, so History can undo them.
 * Nothing here downloads, unpacks or overwrites. The computer's files are read by the tool, not here.
 */
import { lstat, readdir } from 'node:fs/promises'
import { freeBytesOf } from './archives'
import { applyPlan, applyStreamedFiles, planFiles, type StreamedFile } from './changes'
import { identOf, stillLeftover, type LeftoverFile } from './mac-leftovers'
import { gamesPartitions } from './scan'
import { checkDrive } from './safety'
import type { ApplyOutcome, Drive, Partition } from './types'

/** Where the menu reads autoinstall zips from, when the menu runs from tools/. Card paths use "/" only. */
export const PORT_LAUNCHER = 'tools/PortMaster/PortMaster.sh'
export const AUTOINSTALL = 'tools/PortMaster/autoinstall'
/** Most zips one change may copy. */
export const MAX_PORT_FILES = 50
/** Largest zip accepted from the computer, in bytes. Port zips are far smaller. */
export const MAX_PORT_BYTES = 2 * 1024 * 1024 * 1024
/** Free space kept on top of what the copy needs. */
const SPARE_BYTES = 16 * 1024 * 1024
/** A name the card and Windows both accept, ending in .zip. Never a Mac "._" leftover. */
const PORT_NAME = /^(?!\._)[^\\/:*?"<>|\u0000-\u001f]{1,200}\.zip$/i

/** A zip the person chose, as the tool measured it. Computer paths are not in here. */
export interface PickedPort {
  name: string
  bytes: number
  crc32: number
  md5: string
  sha256: string
  /** The Safe Files answer for this zip (#362). A block means it is not copied. */
  safety?: { block: string | null; note: string | null } | null
}

export interface PortRow {
  id: number
  name: string
  bytes: number
  state: 'ready' | 'refused'
  /** Why it is refused, in plain words. Null when ready. */
  reason: string | null
  /** 'matched' when the person gave a checksum and it matched. 'not-given' when they gave none. */
  checked: 'matched' | 'not-given'
  /** A plain line from Safe Files, such as "Not checked", or null. Shown for a zip that is copied. */
  note: string | null
}

export interface PortPlan {
  /** Why nothing can be copied at all, or null. */
  blocked: string | null
  rows: PortRow[]
  /** Mac leftovers ("._" + name) that sit next to a ready zip. Their names only. */
  dotFiles: string[]
  /** Free bytes on the card, or null when they couldn't be measured. */
  freeBytes: number | null
  neededBytes: number
  /** Changes when the card or the choices change. Apply compares it with the preview. */
  signature: string
  partition: Partition | null
}

/** Checks text the person typed. Empty means none given. Anything else must be MD5 (32 hex) or SHA-256 (64 hex). */
export function parseChecksum(text: string | null | undefined): { kind: 'none' } | { kind: 'md5' | 'sha256'; hex: string } | { kind: 'bad' } {
  const value = (text ?? '').trim().toLowerCase()
  if (value === '') return { kind: 'none' }
  if (/^[0-9a-f]{32}$/.test(value)) return { kind: 'md5', hex: value }
  if (/^[0-9a-f]{64}$/.test(value)) return { kind: 'sha256', hex: value }
  return { kind: 'bad' }
}

/** A zip name the copy will accept. */
export function isPortZipName(name: string): boolean {
  return PORT_NAME.test(name)
}

/** Reads the card and decides. Writes nothing. Refuses, with a reason, anything that would be unsafe to copy. */
export async function planPortCopies(drive: Drive, picks: PickedPort[], checks: (string | null)[]): Promise<PortPlan> {
  const empty = (blocked: string, partition: Partition | null = null): PortPlan => ({
    blocked,
    rows: [],
    dotFiles: [],
    freeBytes: null,
    neededBytes: 0,
    signature: '',
    partition
  })
  if (!checkDrive(drive).ok) return empty('This card can not be used for this.')
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1) return empty("Needs exactly one games partition on this card. Nothing was copied.")
  const partition = partitions[0]!
  const root = partition.mountPath!
  if (!Array.isArray(picks) || picks.length === 0) return empty('No zips were chosen.', partition)
  if (picks.length > MAX_PORT_FILES) return empty(`No more than ${MAX_PORT_FILES} zips at once.`, partition)

  const launcher = await lstat(`${root}/${PORT_LAUNCHER}`).catch(() => null)
  if (launcher === null || !launcher.isFile()) {
    return empty(`There is no PortMaster launcher in ${PORT_LAUNCHER.replace('/PortMaster.sh', '')} on this card. Autoinstall reads that folder, so nothing was copied.`, partition)
  }

  let existing: Set<string>
  try {
    const entries = await readdir(`${root}/${AUTOINSTALL}`).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [] as string[]
      throw error
    })
    existing = new Set(entries.map((e) => e.toLowerCase()))
  } catch {
    return empty("The autoinstall folder on the card couldn't be read. Nothing was copied.", partition)
  }

  const rows: PortRow[] = []
  const seen = new Set<string>()
  let neededBytes = 0
  for (let id = 0; id < picks.length; id++) {
    const pick = picks[id]!
    const row: PortRow = { id, name: pick.name, bytes: pick.bytes, state: 'ready', reason: null, checked: 'not-given', note: pick.safety?.note ?? null }
    rows.push(row)
    const refuse = (reason: string) => {
      row.state = 'refused'
      row.reason = reason
      row.note = null
    }
    if (pick.safety?.block) {
      refuse(pick.safety.block)
      continue
    }
    if (!isPortZipName(pick.name)) {
      refuse('This is not a zip name the card accepts.')
      continue
    }
    if (pick.bytes > MAX_PORT_BYTES) {
      refuse('This zip is too large for a port.')
      continue
    }
    if (seen.has(pick.name.toLowerCase())) {
      refuse('Two chosen files have this name. Choose one.')
      continue
    }
    seen.add(pick.name.toLowerCase())
    if (existing.has(pick.name.toLowerCase())) {
      refuse('This name is already in autoinstall. It was not copied over.')
      continue
    }
    const check = parseChecksum(checks[id] ?? null)
    if (check.kind === 'bad') {
      refuse('The checksum is not MD5 (32 characters) or SHA-256 (64 characters).')
      continue
    }
    if (check.kind !== 'none') {
      const actual = check.kind === 'md5' ? pick.md5 : pick.sha256
      if (actual !== check.hex) {
        refuse("The checksum doesn't match this file. It may be damaged or not the published one. It was not copied.")
        continue
      }
      row.checked = 'matched'
    }
    neededBytes += pick.bytes
  }

  const free = await freeBytesOf(root)
  const dotFiles: string[] = []
  for (const row of rows) {
    if (row.state !== 'ready') continue
    const dot = `._${row.name}`
    const info = await lstat(`${root}/${AUTOINSTALL}/${dot}`).catch(() => null)
    if (info !== null && info.isFile() && !info.isSymbolicLink()) dotFiles.push(dot)
  }

  let blocked: string | null = null
  const anyReady = rows.some((r) => r.state === 'ready')
  if (anyReady && free === null) blocked = "The free space on the card couldn't be measured. Nothing was copied."
  else if (anyReady && free !== null && free < neededBytes + SPARE_BYTES) {
    blocked = `The card needs about ${mb(neededBytes + SPARE_BYTES)} free for these zips, but has ${mb(free)}. Nothing was copied.`
  }

  // Free space moves a little by itself (macOS writes its own files), and it is measured again before copying.
  const signature = JSON.stringify({ rows, dotFiles, neededBytes })
  return { blocked, rows, dotFiles, freeBytes: free, neededBytes, signature, partition }
}

function mb(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`
}

/** Copies the zips into autoinstall as one change. Refuses existing names; History can undo it. */
export async function copyPortZips(
  drive: Drive,
  files: StreamedFile[],
  reason: string,
  onProgress: (done: number, total: number) => void,
  signal?: AbortSignal
): Promise<ApplyOutcome> {
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1) return { status: 'failed', reason: 'other' }
  const single: Drive = { ...drive, partitions: [partitions[0]!] }
  return applyStreamedFiles(single, files, reason, (p) => onProgress(p.done, p.total), signal)
}

/**
 * Sets aside the "._" leftovers next to the named zips, through planFiles, so undo can put them back.
 * Returns 'nothing' when none are on the card. Only the files named here are touched.
 */
export async function setAsideDotFiles(
  drive: Drive,
  zipNames: string[]
): Promise<{ status: 'nothing' } | { status: 'done'; names: string[] } | { status: 'failed' }> {
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1 || !checkDrive(drive).ok) return { status: 'failed' }
  const single: Drive = { ...drive, partitions: [partitions[0]!] }
  const root = partitions[0]!.mountPath!
  const found: LeftoverFile[] = []
  for (const name of zipNames) {
    if (!isPortZipName(name)) continue
    const dot = `._${name}`
    const id = await identOf(`${root}/${AUTOINSTALL}/${dot}`)
    if (id !== null) {
      found.push({ path: `${AUTOINSTALL}/${dot}`, folder: AUTOINSTALL, name: dot, bytes: id.bytes, kind: 'apple-double', ident: id.ident })
    }
  }
  // Only files that still carry the Mac marker and the same size as when they were found.
  const { paths } = await stillLeftover(single, found)
  if (paths.length === 0) return { status: 'nothing' }
  const plan = await planFiles(single, paths, 'Remove Mac leftovers next to copied ports')
  if (plan.steps.length === 0) return { status: 'nothing' }
  const outcome = await applyPlan(single, plan)
  return outcome.status === 'done' ? { status: 'done', names: paths.map((p) => p.slice(AUTOINSTALL.length + 1)) } : { status: 'failed' }
}
