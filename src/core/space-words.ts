/**
 * Space words and the unpacking margin, with no Node or Electron imports, so the window can use them too.
 * (core/computer-check.ts pulls in the unpacker, which the window must not load.)
 */

/** Space kept free after unpacking. The unpacker checks against this (os-image.ts re-exports it). */
export const SPACE_MARGIN = 256 * 1024 * 1024

/** Decimal units, as Finder and formatSize show them: 1 GB = 1,000,000,000 bytes. Rounded up, so it never says less. */
export function formatFreeUp(bytes: number): string {
  const gb = 1e9
  if (bytes >= gb) return `${(Math.ceil((bytes / gb) * 10) / 10).toFixed(1)} GB`
  return `${Math.max(1, Math.ceil(bytes / 1e6))} MB`
}
