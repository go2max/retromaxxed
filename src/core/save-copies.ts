/*
 * The save copies the handheld app keeps on the card (handheld/payload/boot.sh, save_list). This file reads the lines the
 * handheld writes, the same way the restore reads them. Nothing here touches the card: the Saves tab uses these results
 * to show the copies, and a bring-back goes through the handheld's own restore.
 *
 * One line per version: store, source folder, name (hex), save id, counter, bytes, file time (seconds, the clock may be wrong).
 * Versions are ordered by the counter, never by the time, so a handheld with a wrong clock still lists them right.
 */

export interface SaveCopyVersion {
  /** The games folder the copy is stored on ("roms" or "roms2"). */
  store: 'roms' | 'roms2'
  /** The games folder the save came from. */
  source: 'roms' | 'roms2'
  /** The save's path inside its games folder, with "/" between folders. */
  path: string
  /** The counter: higher is newer. */
  counter: number
  bytes: number
  /** The file time in seconds, or null when it is not a number. Shown only as "about". */
  seconds: number | null
}

export interface SaveCopyGame {
  source: 'roms' | 'roms2'
  path: string
  /** Newest first, by counter. */
  versions: SaveCopyVersion[]
}

const MAX_LINES = 200_000
const LINE = /^(roms2?)\t(roms2?)\t([0-9a-f]*)\t([0-9]+)\t([0-9]+)\t([0-9]+)\t([0-9]*)$/

/** Turns the hex name the handheld writes into the save's path. Null when it is not even hex, or is not a plain path. */
export function decodeSaveHex(hex: string): string | null {
  if (hex === '' || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) return null
  const bytes = Buffer.from(hex, 'hex')
  const text = bytes.toString('utf8')
  // Written from the bytes, so a name that is not valid UTF-8 cannot be shown exactly: refuse it rather than guess.
  if (Buffer.from(text, 'utf8').compare(bytes) !== 0) return null
  if (text === '' || text.startsWith('/') || text.split('/').some((part) => part === '..' || part === '')) return null
  return text
}

/** Reads the list the handheld wrote. Bad lines are skipped and counted, never guessed at. */
export function parseSaveCopyList(text: string): { games: SaveCopyGame[]; skipped: number } {
  const lines = text.split('\n')
  const byKey = new Map<string, SaveCopyGame>()
  let skipped = 0
  for (const raw of lines.slice(0, MAX_LINES)) {
    const line = raw.replace(/\r$/, '')
    if (line === '') continue
    const m = LINE.exec(line)
    const path = m ? decodeSaveHex(m[3]!) : null
    if (!m || path === null || (m[1] !== 'roms' && m[1] !== 'roms2') || (m[2] !== 'roms' && m[2] !== 'roms2')) {
      skipped += 1
      continue
    }
    const version: SaveCopyVersion = {
      store: m[1] as 'roms' | 'roms2',
      source: m[2] as 'roms' | 'roms2',
      path,
      counter: Number(m[5]),
      bytes: Number(m[6]),
      seconds: m[7] === '' ? null : Number(m[7])
    }
    const key = `${version.source}\u0000${version.path}`
    let game = byKey.get(key)
    if (!game) {
      game = { source: version.source, path, versions: [] }
      byKey.set(key, game)
    }
    game.versions.push(version)
  }
  const games = [...byKey.values()]
  for (const game of games) game.versions.sort((a, b) => b.counter - a.counter)
  games.sort((a, b) => (a.source === b.source ? (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) : a.source < b.source ? -1 : 1))
  return { games, skipped }
}

/** "about 3 Jan 2027" style text for a file time. Only ever "about": the handheld's clock may be wrong. */
export function aboutWhen(seconds: number | null, locale = 'en-GB'): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return 'date not known'
  const date = new Date(seconds * 1000)
  if (Number.isNaN(date.getTime())) return 'date not known'
  return `about ${date.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' })}`
}
