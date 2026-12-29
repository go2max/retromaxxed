/**
 * Whether the backup place has room for a card's backup. Electron-free, so the tests can load it.
 *
 * The room asked for is what the files backup really holds (the plan's byte totals), plus a small reserve. A whole-card
 * copy would need the card's full size, but the app doesn't make one. When the needed or free size is not known, the
 * answer is "unknown" and nothing goes on until the person checks again. It is never read as "enough".
 */
export type RoomCheck =
  | { status: 'ok'; neededBytes: number; freeBytes: number }
  | { status: 'short'; neededBytes: number; freeBytes: number; missingBytes: number }
  | { status: 'unknown' }

/** The reserve kept free on top of the backup: the greater of 200 MB and 5% of the backup. */
export const RESERVE_MIN_BYTES = 200e6
export const RESERVE_SHARE = 0.05

/** The room a files backup needs, from the plan's byte totals (boot, BIOS, settings and saves), plus the reserve. */
export function neededForFilesBackup(plan: { boot: { bytes: number }; bios: { bytes: number }; settings: { bytes: number }; saves: { bytes: number } }): number {
  const parts = [plan.boot.bytes, plan.bios.bytes, plan.settings.bytes, plan.saves.bytes]
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return Number.NaN
  const used = parts.reduce((sum, n) => sum + n, 0)
  return used + Math.max(RESERVE_MIN_BYTES, used * RESERVE_SHARE)
}

export function roomCheck(neededBytes: number | null, freeBytes: number | null): RoomCheck {
  if (neededBytes === null || !Number.isFinite(neededBytes) || neededBytes <= 0) return { status: 'unknown' }
  if (freeBytes === null || !Number.isFinite(freeBytes) || freeBytes < 0) return { status: 'unknown' }
  if (freeBytes >= neededBytes) return { status: 'ok', neededBytes, freeBytes }
  return { status: 'short', neededBytes, freeBytes, missingBytes: neededBytes - freeBytes }
}

/** A size in plain words, rounded up: "12 GB", "900 MB". */
export function roomWords(bytes: number): string {
  const gb = bytes / 1e9
  if (gb >= 1) return `${Math.ceil(gb)} GB`
  return `${Math.max(1, Math.ceil(bytes / 1e6))} MB`
}
