/**
 * The command-line helper's logic: the same scan as the app, for one psx folder, printed as a table. Read only.
 * Built into scripts/check-ps1-discs.mjs (one file, no install). Never writes, never follows links.
 */
import { lstat, readdir } from 'node:fs/promises'
import { scanPsxFolder, stemOf } from './ps1-cards'

const GAME_EXT = ['.cue', '.bin', '.img', '.iso', '.chd', '.pbp', '.zip', '.7z', '.m3u']
const WORDS: Record<string, string> = {
  fine: 'fine',
  'likely-menu': 'MENU (most likely)',
  'wont-start': "WON'T START (most likely)",
  'cannot-tell': "can't tell"
}

/** Lines of the table for one folder. Throws a plain message when the folder can't be read. */
export async function checkFolder(folder: string): Promise<string[]> {
  const info = await lstat(folder).catch(() => null)
  if (!info || !info.isDirectory()) throw new Error('That is not a folder. Give the psx folder itself.')
  const entries = await readdir(folder, { withFileTypes: true })
  const names = entries.filter((e) => e.isFile()).map((e) => e.name)
  const games = names
    .filter((n) => GAME_EXT.some((x) => n.toLowerCase().endsWith(x)))
    .map((n) => ({ id: n, title: stemOf(n), fileName: n }))
  const scan = await scanPsxFolder(folder, null, games)
  const lines: string[] = []
  lines.push(`${'FILE'.padEnd(40)}  ${'VERDICT'.padEnd(26)}  REASON / NEXT STEP`)
  for (const g of scan.games) {
    const verdict = g.disc ? WORDS[g.disc.verdict] ?? g.disc.verdict : 'not checked'
    const reason = g.words.outcome === 'This game should start.' ? g.words.why : g.words.why
    lines.push(`${g.fileName.slice(0, 40).padEnd(40)}  ${verdict.padEnd(26)}  ${reason} ${g.words.can === 'Nothing to do.' ? '' : 'Next: ' + g.words.can}`)
    lines.push(`${''.padEnd(40)}  ${''.padEnd(26)}  ${g.disc?.reasons.length ? 'Detail: ' + g.disc.reasons.join(' ') : ''}`.trimEnd())
  }
  if (scan.games.length === 0) lines.push('(no game files in this folder)')
  for (const c of scan.cards) {
    const state = c.report.readable
      ? c.report.problems.length === 0
        ? `Reads fine, ${c.report.saves.length} save(s).`
        : `Something is wrong: ${c.report.problems.map((p) => p.text).join(' ')}`
      : `Not readable as a card: ${c.report.problems.map((p) => p.text).join(' ')}`
    lines.push(`${c.name.slice(0, 40).padEnd(40)}  ${'memory card'.padEnd(26)}  ${state}`)
  }
  for (const n of scan.notes) lines.push(`note: ${n}`)
  return lines
}
