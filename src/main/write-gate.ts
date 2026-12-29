/**
 * The one place that answers "may this card be changed?" for the main process. Tools go through it (tools.ts), and so
 * do the card-changing handlers in index.ts. It never writes to the card.
 *
 * For each exFAT partition it uses, in order: a direct check when this process may read the partition (Linux with
 * rights, see src/core/exfat-source.ts), else the result stored for this card in its backup folder, else "couldn't
 * check". The answer is kept for this session per card (the computer's name for it plus its fingerprint), so a card
 * is checked once per session unless the check-up asks again.
 */
import { access, constants } from 'node:fs/promises'
import { checkExfat } from '../core/exfat-check'
import { readStore, writeStore } from '../core/exfat-store'
import { openReadOnly } from '../core/exfat-source'
import { fingerprintOf } from '../core/save-vault'
import { gateFor, partitionCheckOf, type PartitionCheck, type WriteGate } from '../core/write-gate'
import { checkDrive } from '../core/safety'
import type { Drive, Partition } from '../core/types'

const session = new Map<string, PartitionCheck[]>()

/** The key one card is kept under for this session. Two cards with the same fingerprint have different drive ids. */
export function gateKey(drive: Drive): string {
  return `${drive.id}|${fingerprintOf(drive) ?? ''}`
}

/** Forgets what this session knows about a card, so the next change checks it again. */
export function forgetGate(drive: Drive): void {
  session.delete(gateKey(drive))
}

const isExfat = (p: Partition): boolean => (p.filesystem ?? '').toLowerCase() === 'exfat'

/** Checks every exFAT partition of the card, and keeps the results for the card and for this session. */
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
  const checks: PartitionCheck[] = []
  for (const [index, partition] of drive.partitions.entries()) {
    if (!isExfat(partition)) continue
    const label = partition.label ?? partition.realLabel ?? null
    const size = partition.size
    const direct = platform === 'linux' && partition.device ? await canRead(partition.device) : false
    if (direct && size !== null) {
      const opened = await openReadOnly(partition.device as string, 0, size).then(
        (o) => o,
        () => null
      )
      if (opened) {
        try {
          const result = await checkExfat(opened.source)
          checks.push(partitionCheckOf(index, label, size, result, when, true))
          continue
        } finally {
          await opened.close()
        }
      }
    }
    const kept = stored?.find((c) => c.index === index && c.size === size)
    if (kept) {
      checks.push({ ...kept, direct: false })
      continue
    }
    checks.push({
      index,
      label,
      size,
      verdict: 'could-not-check',
      headline: "Couldn't check this card.",
      lines: [
        "This computer doesn't let the app read this partition, and no earlier check is kept for it. A full backup can check it."
      ],
      when,
      direct: false
    })
  }
  if (vault && fingerprint && checks.length > 0) await writeStore(vault, fingerprint, checks)
  return checks
}

async function canRead(device: string): Promise<boolean> {
  return access(device, constants.R_OK).then(
    () => true,
    () => false
  )
}

/** Checks the card again and keeps the answer for this session, so the next change uses it. Used by the check-up. */
export async function refreshCardFiles(drive: Drive, vault: string | null): Promise<PartitionCheck[]> {
  const checks = await checkCardFiles(drive, vault)
  session.set(gateKey(drive), checks)
  return checks
}

/**
 * The gate for a change to this card. Asks the session first; the check runs only once per session per card.
 * `force` checks again (the check-up asks for this).
 */
export async function gateCardWrite(drive: Drive, vault: string | null, force = false): Promise<WriteGate> {
  const key = gateKey(drive)
  if (!force) {
    const known = session.get(key)
    if (known) return gateFor(known)
  }
  const checks = await checkCardFiles(drive, vault)
  session.set(key, checks)
  return gateFor(checks)
}
