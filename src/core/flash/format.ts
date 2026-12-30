/**
 * Making a card ready to be the games card: one exFAT partition on an MBR table, its own name, the console folders.
 * The app side. It checks the card, writes the format job, starts the privileged helper (format-helper.ts), and then
 * checks the card again itself. A card is reported ready only when that check passes. Nothing else says so.
 *
 * Destructive. The disk is named only by the id that the guard has just checked again. Formatting cannot be undone:
 * the History list does not record it, and the screens say so before the person confirms.
 */
import { writeVerified } from '../verified-write'
import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { realpathOfNearest } from '../real-path'
import { listDrives as realListDrives } from '../drives'
import type { Drive } from '../types'
import { defaultProtectedPaths } from './check'
import { decideFormat } from './format-look'
import { createJobFolder, jobPaths, newToken } from './job'
import { writeFormatJob, type FormatJobFields } from './format-job'
import { normalizeLabel, MKFS_EXFAT_PATHS, topLevelFolders } from './format-plan'
import { privilegedLaunch, runCommand, type CommandRunner } from './platform'
import { checkCardAccess, type RawOpen } from './mac-access'
import { NOT_PERMITTED_TEXT } from './mac-access-words'
import { tryAcquireFlashLock } from './lock'
import { FLASHING_ENABLED } from './switch'
import { existsSync } from 'node:fs'
import type { CardShape } from '../games-card'
import type { FormatTarget, FormatRefusal } from './format-check'
import type { FormatResult } from './format-helper'

export { checkFormatTarget, type FormatTarget, type FormatRefusal, type FormatCheck } from './format-check'

export interface ReadyCheck {
  ok: boolean
  /** Plain words for the screen. Never a path. */
  text: string
}

export interface FormatRequest {
  target: FormatTarget
  /** As typed by the person. Normalised with normalizeLabel. */
  label: string
  /** Top-level folder names to create, as the app knows them (lower case). Invalid names are left out and listed in `left`. */
  folders: string[]
  /** Remembered system cards' fingerprints, from the app's records. A match is refused. */
  rememberedFingerprints: string[]
  /** The name the person typed as the second confirmation. */
  typedName: string | null
  systemCards: CardShape[]
}

export type FormatOutcome =
  | { status: 'refused'; reason: FormatRefusal; text: string }
  | { status: 'declined' }
  /** The format did not finish. cardTouched says whether the card may be part-made. */
  | { status: 'failed'; cardTouched: boolean; text: string; reason?: 'not-permitted' }
  /** The card was formatted, but the check afterwards did not pass. It is not ready. */
  | { status: 'not-ready'; text: string }
  | { status: 'ready'; label: string; folders: string[]; left: string[] }

export interface FormatDeps {
  /** Overrides FLASHING_ENABLED. Tests only. */
  enabled?: boolean
  platform: NodeJS.Platform
  listDrives?: (platform: NodeJS.Platform) => Promise<Drive[]>
  runner?: CommandRunner
  execPath: string
  helperPath: string
  jobRoot?: string
  protectedPaths?: string[]
  /** macOS card check (mac-access.ts). Tests inject it; the app uses the real open. */
  rawOpen?: RawOpen
  launchTimeoutMs?: number
  /** True when a program exists at this path. Used to refuse before anything is written. */
  exists?: (path: string) => boolean
}

/** The helper ran but wrote no result: its exit code and output say whether it started at all. */
function declinedLaunch(error: unknown, platform: NodeJS.Platform): boolean {
  if (!error || typeof error !== 'object') return false
  const e = error as { code?: unknown; stdout?: unknown; stderr?: unknown }
  const text = `${String(e.stdout ?? '')}\n${String(e.stderr ?? '')}`
  if (platform === 'linux') return e.code === 126 || e.code === 127
  if (platform === 'darwin') return /-128\b|User canceled/i.test(text)
  if (platform === 'win32') return /DECLINED/.test(text) || e.code === 1223
  return false
}

function touchedWords(touched: boolean): string {
  return touched
    ? 'The card may be partly changed. Format it again before you use it, or take it out and leave it alone.'
    : 'The card was not changed.'
}

/** The card's files, as the state the screens show. Plain words only. */
export function needsTypedName(filesOnCard: number | null): boolean {
  return filesOnCard === null || filesOnCard > 0
}

/**
 * The check after the format, done by the app: the card is listed again, has one exFAT partition with the name, has
 * the folders, and a test file can be written and read back. Anything that can't be read counts as a failed check.
 */
export async function checkFormattedCard(
  id: string,
  size: number,
  label: string,
  folders: string[],
  platform: NodeJS.Platform,
  listDrives: (platform: NodeJS.Platform) => Promise<Drive[]>
): Promise<ReadyCheck> {
  let list: Drive[]
  try {
    list = await listDrives(platform)
  } catch {
    return { ok: false, text: "The computer couldn't list its drives again, so the card can't be checked. It is not ready." }
  }
  const card = list.find((d) => d.id === id)
  if (!card) return { ok: false, text: 'The card is not listed after the format. It is not ready.' }
  if (card.size !== size) return { ok: false, text: 'The card has a different size after the format. It is not ready.' }
  if (card.partitions.length !== 1) return { ok: false, text: `The card has ${card.partitions.length} partitions, not one. It is not ready.` }
  const part = card.partitions[0]!
  const fs = (part.filesystem ?? '').toLowerCase()
  if (fs !== 'exfat') return { ok: false, text: `The card is not exFAT${part.filesystem ? ` (it reads as ${part.filesystem})` : ''}, or this computer can't tell. It is not ready.` }
  if ((part.label ?? '') !== label) return { ok: false, text: `The card's name reads as "${part.label ?? ''}", not "${label}". It is not ready.` }
  if (!part.mountPath) return { ok: false, text: "The card isn't mounted on this computer, so its folders and files couldn't be checked. Plug it in again, then check it. It is not ready." }
  const root = part.mountPath.replace(/[\\/]+$/, '')
  try {
    for (const folder of folders) await mkdir(`${root}/${folder}`, { recursive: true })
    const names = await readdir(part.mountPath)
    const missing = folders.filter((f) => !names.includes(f))
    if (missing.length) return { ok: false, text: `Some folders are missing from the card: ${missing.join(', ')}. It is not ready.` }
    const testName = `${root}/rk3326-format-check.txt`
    const token = newToken()
    // Written, flushed and read back with SHA-256 compared (verified-write.ts). A difference throws: the card is not ready.
    await writeVerified({ path: testName, data: Buffer.from(token, 'utf8') })
    await rm(testName, { force: true })
  } catch {
    return { ok: false, text: "The card couldn't be written to and read back, so it can't be checked. It is not ready." }
  }
  return { ok: true, text: 'The card is ready to be the games card.' }
}

/**
 * Formats the card as the games card. Every check runs again here and in the helper. The card is ready only when the
 * check afterwards passes. A declined password prompt, a refused step and a failed step each come back as their own status.
 */
export async function formatGamesCard(request: FormatRequest, deps: FormatDeps): Promise<FormatOutcome> {
  if (!(deps.enabled ?? FLASHING_ENABLED)) return { status: 'refused', reason: 'off', text: 'Formatting is switched off in this version of the app.' }
  const label = normalizeLabel(request.label)
  if (!label) return { status: 'refused', reason: 'label', text: 'The name can be 1 to 11 letters, digits, "_" or "-", and cannot be EASYROMS.' }
  const folderPick = topLevelFolders(request.folders)
  const platform = deps.platform
  const listDrives = deps.listDrives ?? realListDrives
  const runner = deps.runner ?? runCommand

  const release = tryAcquireFlashLock(request.target.id)
  if (!release) return { status: 'refused', reason: 'busy', text: 'A card is being written. Wait for it to finish first.' }
  let folder: string | null = null
  try {
    let list: Drive[]
    try {
      list = await listDrives(platform)
    } catch {
      return { status: 'refused', reason: 'not-allowed', text: 'The computer could not list its drives, so nothing was changed.' }
    }
    // Mount paths are resolved the same way the write's checks resolve them.
    const resolved: Drive[] = await Promise.all(
      list.map(async (d) => ({
        ...d,
        partitions: await Promise.all(d.partitions.map(async (p) => ({ ...p, mountPath: p.mountPath ? await realpathOfNearest(p.mountPath) : null })))
      }))
    )
    const protectedPaths = await Promise.all((deps.protectedPaths ?? defaultProtectedPaths()).map((p) => realpathOfNearest(p)))
    const decision = await decideFormat(request.target, resolved, request.systemCards, platform, request.rememberedFingerprints, protectedPaths)
    if (!decision.ok) return { status: 'refused', reason: decision.reason === 'unreadable' ? 'unreadable' : 'system-card', text: decision.text }

    // Asked only after the card is known to be allowed. The name is needed when files may be there, or the card can't be read.
    if (decision.needsName && request.typedName !== request.target.name) {
      return { status: 'refused', reason: 'name-not-typed', text: "Type the card's name exactly as it is shown, to confirm." }
    }

    const exists = deps.exists ?? ((p: string) => existsSync(p))
    if (platform === 'linux') {
      if (!exists('/usr/sbin/sfdisk')) return { status: 'refused', reason: 'no-tool', text: 'sfdisk is not installed on this computer, so the card cannot be formatted here.' }
      if (!MKFS_EXFAT_PATHS.some((p) => exists(p))) {
        return { status: 'refused', reason: 'no-tool', text: 'mkfs.exfat is not installed on this computer, so no exFAT card can be made here. Install exfatprogs, then try again.' }
      }
    }

    const fields: Omit<FormatJobFields, 'token'> = {
      targetId: request.target.id,
      targetName: request.target.name,
      expectedSize: request.target.size,
      partitions: request.target.partitions.map((p) => ({ label: p.label, filesystem: p.filesystem, size: p.size, mountPath: p.mountPath })),
      label,
      systemCards: request.systemCards.map((c) => ({
        size: c.size,
        partitions: c.partitions.map((p) => ({ label: p.label, filesystem: p.filesystem, size: p.size, mountPath: null }))
      })),
      rememberedFingerprints: request.rememberedFingerprints
    }
    folder = await createJobFolder(deps.jobRoot)
    const token = newToken()
    const jobPath = await writeFormatJob(folder, { ...fields, token }, platform)
    const launch = privilegedLaunch(platform, { execPath: deps.execPath, helperPath: deps.helperPath, jobPath })
    if (!launch) return { status: 'refused', reason: 'unsafe-path', text: 'The app is in a folder this system cannot safely pass to the administrator prompt. Move it, then try again.' }
    // macOS: the removable-volume question comes first (the card check), then the password. Refused: nothing starts.
    if ((await checkCardAccess(request.target.id, platform, deps.rawOpen)) === 'not-permitted') {
      return { status: 'failed', cardTouched: false, reason: 'not-permitted', text: NOT_PERMITTED_TEXT }
    }

    let launchError: unknown = null
    try {
      await runner(launch.file, launch.args, { timeout: deps.launchTimeoutMs ?? 30 * 60_000 })
    } catch (error) {
      launchError = error
    }
    const result = await readResult(jobPaths(folder).result, token)
    if (!result) {
      if (declinedLaunch(launchError, platform)) return { status: 'declined' }
      // No result means the helper may have started. Unknown counts as touched.
      return { status: 'failed', cardTouched: true, text: `The format did not report back. ${touchedWords(true)}` }
    }
    if (result.status === 'refused') return { status: 'refused', reason: 'changed', text: result.reason }
    if (result.status === 'failed') return { status: 'failed', cardTouched: result.cardTouched, text: `${result.reason} ${touchedWords(result.cardTouched)}` }

    const check = await checkFormattedCard(request.target.id, request.target.size, label, folderPick.folders, platform, listDrives)
    if (!check.ok) return { status: 'not-ready', text: check.text }
    return { status: 'ready', label, folders: folderPick.folders, left: folderPick.left }
  } catch {
    return { status: 'failed', cardTouched: true, text: `The format could not finish. ${touchedWords(true)}` }
  } finally {
    release()
    if (folder) await rm(folder, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** The helper's result for this job's token, or null. */
async function readResult(path: string, token: string): Promise<FormatResult | null> {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as { token?: unknown; status?: unknown }
    if (parsed.token !== token) return null
    return parsed as unknown as FormatResult
  } catch {
    return null
  }
}
