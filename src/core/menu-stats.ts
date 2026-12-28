import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { allConsoles, consoleName } from './consoles'
import { cleanText, csvCell } from './library-export'
import { parseListDate } from './last-played'
import { scanGameList } from './gamelist-edit'
import { gamesPartitions } from './scan'
import { checkDrive } from './safety'
import { compareTitles, type MenuRow, type MenuStats } from './menu-counts'
import type { Drive } from './types'

/*
 * Menu counts (issue #120). Reads the menu's own <playcount> and <lastplayed> from each console's gamelist.xml,
 * for people who never installed the handheld helper. These are how often a game was started, not how long it was
 * played, so they are never added to the play times the helper records. Read only: nothing on the card changes.
 */

const MAX_GAMELIST_BYTES = 20 * 1024 * 1024
const MAX_COUNT = 1_000_000_000
const EARLIEST_TIME = 946_684_800 // 2000-01-01; earlier dates are a wrong clock or damage
const FUTURE_SLACK_SECONDS = 24 * 60 * 60
const MAX_TITLE = 300

/** Reads the menu's counts for every console on every games partition. Only reads. */
export async function readMenuStats(drive: Drive): Promise<MenuStats | null> {
  if (!checkDrive(drive).ok) return null
  const partitions = gamesPartitions(drive)
  const now = Math.floor(Date.now() / 1000)
  const out: MenuStats = {
    rows: [],
    unreadable: [],
    noCounts: true,
    anyLists: false,
    hasGamesCard: partitions.length > 0,
    twoCards: partitions.length > 1,
    ignored: { futureDates: 0, wrongDates: 0, damagedCounts: 0, duplicates: 0 }
  }
  const seen = new Set<string>()
  for (let card = 0; card < partitions.length; card++) {
    const root = partitions[card]!.mountPath!
    for (const info of allConsoles()) {
      const dir = join(root, info.folder)
      const name = await gamelistName(dir)
      if (name === null) continue
      out.anyLists = true
      const text = await readList(join(dir, name))
      if (text === null) {
        out.unreadable.push({ console: consoleName(info.folder), card })
        continue
      }
      for (const entry of scanGameList(text)) {
        const path = entry.path
        if (!path) continue
        const key = `${card}\u0000${info.folder}\u0000${path.toLowerCase()}`
        if (seen.has(key)) {
          out.ignored.duplicates++
          continue
        }
        seen.add(key)
        const raw = entry.playcount?.value.trim() ?? ''
        if (raw === '' || raw === '0') continue
        const starts = /^\d{1,10}$/.test(raw) ? Number(raw) : NaN
        if (!Number.isFinite(starts) || starts < 1 || starts > MAX_COUNT) {
          out.ignored.damagedCounts++
          continue
        }
        let lastStarted = parseListDate(entry.lastplayed?.value ?? null)
        if (lastStarted !== null && lastStarted > now + FUTURE_SLACK_SECONDS) {
          out.ignored.futureDates++
          lastStarted = null
        } else if (lastStarted !== null && lastStarted < EARLIEST_TIME) {
          out.ignored.wrongDates++
          lastStarted = null
        } else if (lastStarted === null && (entry.lastplayed?.value ?? '').trim() !== '') {
          out.ignored.wrongDates++
        }
        const base = path.split('/').pop() ?? path
        const nameTag = cleanText(entry.name?.value ?? '', MAX_TITLE)
        out.rows.push({
          card,
          console: consoleName(info.folder),
          folder: info.folder,
          title: nameTag || cleanText(base.replace(/\.[^.]*$/, ''), MAX_TITLE) || cleanText(base, MAX_TITLE),
          fileName: cleanText(base, MAX_TITLE),
          starts,
          lastStarted
        })
      }
    }
  }
  out.noCounts = out.rows.length === 0
  return out
}

const CSV_HEADERS = ['Title', 'Console', 'Times started (counted by the menu)', 'Last started (menu date, UTC)', 'File name']

/** "2001-05-09 14:30" from unix seconds, UTC. Empty when there is no date. */
function dateText(seconds: number | null): string {
  if (seconds === null) return ''
  return new Date(seconds * 1000).toISOString().slice(0, 16).replace('T', ' ')
}

/**
 * The CSV as text: a byte order mark, CRLF lines, formula-safe cells. Holds no card names and no paths, only the
 * menu's own counts. Rows keep the order given.
 */
export function buildMenuCsv(rows: MenuRow[]): string {
  const sorted = [...rows].sort((a, b) => b.starts - a.starts || compareTitles(a, b))
  const lines = [CSV_HEADERS, ...sorted.map((r) => [r.title, r.console, String(r.starts), dateText(r.lastStarted), r.fileName])]
  return `\uFEFF${lines.map((cells) => cells.map((c) => csvCell(c)).join(',')).join('\r\n')}\r\n`
}

async function gamelistName(dir: string): Promise<string | null> {
  const names = await readdir(dir, { withFileTypes: true }).catch(() => null)
  if (!names) return null
  const entry = names.find((e) => e.name.toLowerCase() === 'gamelist.xml' && e.isFile())
  return entry ? entry.name : null
}

/** Null when the list is missing, too big, read-failing, has an entity declaration, or isn't a game list. */
async function readList(path: string): Promise<string | null> {
  const info = await stat(path).catch(() => null)
  if (!info || !info.isFile() || info.size > MAX_GAMELIST_BYTES) return null
  const text = await readFile(path, 'utf8').catch(() => null)
  if (text === null || /<!ENTITY/i.test(text)) return null
  if (!/<gameList[\s>]/.test(text) || !/<\/gameList\s*>/.test(text)) return null
  return text
}
