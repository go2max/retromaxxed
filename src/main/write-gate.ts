/**
 * The one place that answers "may this card be changed?" for the main process. Tools go through it (tools.ts), and so
 * do the card-changing handlers in index.ts and the other card-facing modules. It never writes to the card.
 *
 * For each exFAT partition, in order: a direct check when this process may read the partition (Linux with rights),
 * else the result stored for this card in its backup folder, else "couldn't check". A stored result only applies to the
 * drive it was made for. The answer is kept for this session per card. A card is checked again when the check-up asks,
 * after "I repaired this card" (with a new full backup), or when the card is made new through the app.
 */
import { access, constants } from 'node:fs/promises'
import { checkExfat } from '../core/exfat-check'
import { deleteStore, readStore, writeStore } from '../core/exfat-store'
import { openReadOnly } from '../core/exfat-source'
import { listBackups } from '../core/backup'
import { fingerprintOf } from '../core/save-vault'
import { cardMark, isStrongMark } from '../core/card-mark'
import { macCheck, windowsCheck } from '../core/system-check'
import { runSystemTool, systemCheckAllowed } from './system-check-run'
import { checkDrive } from '../core/safety'
import { gateFor, partitionCheckOf, repairDecision, type PartitionCheck, type RepairOutcome, type WriteGate } from '../core/write-gate'
import type { Drive, Partition } from '../core/types'

/** This session's answers, per card mark (see card-mark.ts). Only strong marks are kept: a weak card is checked every time. */
const session = new Map<string, { id: string; checks: PartitionCheck[] }>()

/** The key one card is kept under for this session: its mark, which changes when a different card is in the slot. */
export function gateKey(drive: Drive): string {
  return cardMark(drive)
}

/** Forgets what this session knows about a card, so the next change checks it again. */
export function forgetGate(drive: Drive): void {
  session.delete(gateKey(drive))
}

/**
 * Drops every answer whose card is no longer in the list, or whose slot now holds a different card. Called with each
 * fresh listing, so a card that was pulled never keeps its "fine" for the next card put in its place.
 */
export function dropAbsentCards(listed: Drive[]): void {
  for (const [key, entry] of session) {
    if (!listed.some((d) => d.id === entry.id && cardMark(d) === key)) session.delete(key)
  }
}

const isExfat = (p: Partition): boolean => (p.filesystem ?? '').toLowerCase() === 'exfat'

async function canRead(device: string): Promise<boolean> {
  return access(device, constants.R_OK).then(
    () => true,
    () => false
  )
}

/**
 * Reads one partition: directly on Linux with rights, or with the computer's own read-only tool on macOS (diskutil
 * verifyVolume) and Windows (chkdsk, no repair switch). Null when it can't be read here. A tool never runs while another
 * job holds the card, and never with a repair switch.
 */
async function directCheck(drive: Drive, index: number, partition: Partition, platform: NodeJS.Platform, when: string): Promise<PartitionCheck | null> {
  const label = partition.label ?? partition.realLabel ?? null
  const size = partition.size
  if (platform === 'darwin' || platform === 'win32') {
    if (!systemCheckAllowed()) return null
    if (platform === 'darwin') return macCheck(partition.device, label, runSystemTool, when, index, size)
    const letter = partition.mountPath?.match(/^([A-Za-z]):\\$/)?.[1] ?? null
    return windowsCheck(letter, runSystemTool, when, index, label, size, process.env.SystemRoot ?? 'C:\\Windows')
  }
  if (platform !== 'linux' || !partition.device || size === null || !(await canRead(partition.device))) return null
  const opened = await openReadOnly(partition.device, 0, size).then(
    (o) => o,
    () => null
  )
  if (!opened) return null
  try {
    const result = await checkExfat(opened.source)
    return partitionCheckOf(index, label, size, result, when, true)
  } finally {
    await opened.close()
  }
}

/** The checks of every exFAT partition this process can read. Null when any of them can't be read here. */
export async function directChecks(drive: Drive, platform: NodeJS.Platform = process.platform): Promise<PartitionCheck[] | null> {
  const when = new Date().toISOString()
  const out: PartitionCheck[] = []
  for (const [index, partition] of drive.partitions.entries()) {
    if (!isExfat(partition)) continue
    const check = await directCheck(drive, index, partition, platform, when)
    if (!check) return null
    out.push(check)
  }
  return out
}

/** Checks every exFAT partition of the card. Keeps a result on the computer only when every check was made directly. */
export async function checkCardFiles(drive: Drive, vault: string | null, platform: NodeJS.Platform = process.platform): Promise<PartitionCheck[]> {
  const when = new Date().toISOString()
  // checkDrive comes first: a drive that isn't safe is never read, and is reported as "couldn't check".
  const safe = checkDrive(drive)
  if (!safe.ok) {
    return drive.partitions.flatMap((p, index) =>
      isExfat(p)
        ? [{ index, label: p.label ?? p.realLabel ?? null, size: p.size, verdict: 'could-not-check' as const, headline: "Couldn't check this card.", lines: [safe.reason], when, direct: false }]
        : []
    )
  }
  const fingerprint = fingerprintOf(drive)
  const stored = vault && fingerprint ? await readStore(vault, fingerprint) : null
  // A stored result is for the drive it was made for. Another drive with the same size is not the same card.
  const usable = stored && stored.driveId === drive.id ? stored : null
  const otherCard = stored !== null && usable === null
  const checks: PartitionCheck[] = []
  for (const [index, partition] of drive.partitions.entries()) {
    if (!isExfat(partition)) continue
    const label = partition.label ?? partition.realLabel ?? null
    const size = partition.size
    const direct = await directCheck(drive, index, partition, platform, when)
    // A check that couldn't be finished (the card is busy, the tool failed) says nothing new: an earlier result stays.
    if (direct && direct.verdict !== 'could-not-check') {
      checks.push(direct)
      continue
    }
    const kept = usable?.checks.find((c) => c.index === index && c.size === size)
    if (kept) {
      checks.push({ ...kept, direct: false })
      continue
    }
    if (direct) {
      checks.push(direct)
      continue
    }
    checks.push({
      index,
      label,
      size,
      verdict: 'could-not-check',
      headline: "Couldn't check this card.",
      lines: [
        otherCard
          ? "A result was kept for a card of this size, but this drive is not known to be that card, so it is not used. Check this card on a computer that can read it."
          : "This computer doesn't let the app read this partition, and no earlier check is kept for it. Check the card on a computer that can read it, or make it new."
      ],
      when,
      direct: false
    })
  }
  // Only real checks replace the stored result: a "couldn't check" never overwrites a "don't write".
  if (vault && fingerprint && checks.length > 0 && checks.every((c) => c.direct && c.verdict !== 'could-not-check')) await writeStore(vault, fingerprint, drive.id, checks)
  return checks
}

/** Checks the card again and keeps the answer for this session, so the next change uses it. Used by the check-up. */
export async function refreshCardFiles(drive: Drive, vault: string | null): Promise<PartitionCheck[]> {
  const checks = await checkCardFiles(drive, vault)
  rememberAnswer(drive, checks)
  return checks
}

/** Keeps the answer for this card only when its mark is strong; a weak card's answer is used once, never again. */
function rememberAnswer(drive: Drive, checks: PartitionCheck[]): void {
  if (isStrongMark(drive)) session.set(gateKey(drive), { id: drive.id, checks })
  else session.delete(gateKey(drive))
}

/**
 * The gate for a change to this card. Asks the session first; the check runs only once per session per card.
 * `force` checks again.
 */
export async function gateCardWrite(drive: Drive, vault: string | null, force = false): Promise<WriteGate> {
  const key = gateKey(drive)
  if (!force && isStrongMark(drive)) {
    const known = session.get(key)
    if (known) return gateFor(known.checks)
  }
  const checks = await checkCardFiles(drive, vault)
  rememberAnswer(drive, checks)
  return gateFor(checks)
}

/** "I repaired this card": a new check, lifting the stored result only when the decision says free. */
export async function repairCardCheck(drive: Drive, vault: string | null): Promise<{ outcome: RepairOutcome; checkedOn: string | null }> {
  const fingerprint = fingerprintOf(drive)
  const stored = vault && fingerprint ? await readStore(vault, fingerprint) : null
  const backups = vault ? (await listBackups(vault).catch(() => [])).filter((b) => b.complete) : []
  const backupCreated = backups.reduce<string | null>((latest, b) => (latest === null || b.created > latest ? b.created : latest), null)
  const fresh = await directChecks(drive)
  const outcome = repairDecision({ storedWhen: stored?.when ?? null, backupCreated, fresh })
  if (outcome.kind === 'free' && vault && fingerprint && fresh) {
    await writeStore(vault, fingerprint, drive.id, fresh)
    rememberAnswer(drive, fresh)
  }
  return { outcome, checkedOn: stored?.when ?? null }
}

/** The card was made new through the app: the stored and session results for it no longer describe it. */
export async function forgetCardCheck(drive: Drive, vault: string | null): Promise<void> {
  forgetGate(drive)
  if (vault) await deleteStore(vault)
}
