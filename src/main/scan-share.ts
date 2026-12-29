import type { CardReport, Drive } from '../core/types'

/**
 * Two scans of the same card that start at the same time share one run. The card is read once, and both callers
 * get the same report. A finished scan is not kept, so a scan started later always reads the card again.
 */
const running = new Map<string, Promise<CardReport>>()

function keyOf(drive: Drive): string {
  return [drive.id, ...drive.partitions.map((p) => `${p.label ?? ''}=${p.mountPath ?? ''}`)].join('\n')
}

export function scanShared(drive: Drive, run: () => Promise<CardReport>): Promise<CardReport> {
  const key = keyOf(drive)
  const existing = running.get(key)
  if (existing) return existing
  const made: Promise<CardReport> = run().finally(() => {
    if (running.get(key) === made) running.delete(key)
  })
  running.set(key, made)
  return made
}
