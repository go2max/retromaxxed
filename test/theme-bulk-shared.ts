/* Shared by theme-bulk-kill.test.ts and theme-bulk-harness.ts. Plain data only. */
export const KILL_THEME_FILES = ['theme.xml', ...Array.from({ length: 120 }, (_, i) => `part/${i}.png`)]

/** Small, different bytes for each file, so a half-written file can't pass for a whole one. */
export function killThemeBytes(rel: string): Buffer {
  return Buffer.from(`${rel} `.repeat(30 + (rel.length % 9)), 'utf8')
}
