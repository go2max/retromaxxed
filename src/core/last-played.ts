import { open, readdir, readFile, stat } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { applyEdits, type TextEdit } from './changes'
import { sha256 } from './game-check'
import { allConsoles, consoleInfo } from './consoles'
import { scanGameList, setGameTags } from './gamelist-edit'
import type { GameFixOutcome, LastPlayedPlan } from './handheld-types'
import { checkDrive } from './safety'
import { gamesPartitions, otherGamesRoots } from './scan'
import type { Drive, Partition } from './types'

/*
 * The menu sorts its "last played" list by <lastplayed> and shows every game with a <playcount> above 0.
 * Cards sold with games often carry the seller's history. Cleaning removes only those two tags, for the
 * games chosen, and the change can be undone as one step.
 */

const PLAY_RECORDS = ['plays.jsonl', 'plays-totals.jsonl']
const MAX_RECORD_BYTES = 4 * 1024 * 1024
const MAX_RECORD_LINE = 8192
const MAX_GAMELIST_BYTES = 20 * 1024 * 1024

interface Candidate {
  gameId: string
  partition: Partition
  folder: string
  rel: string
  title: string
  playCount: number
  lastRaw: string | null
  lastPlayed: number | null
  recordedHere: boolean
}

/** What the menu would list as played, and whether this handheld has recorded the game itself. Only reads. */
export async function planLastPlayed(drive: Drive): Promise<LastPlayedPlan> {
  const found = await gather(drive)
  return { games: found.candidates.map(toPlanGame), version: found.version }
}

/**
 * Removes the menu's played history for chosen games: only <playcount> and <lastplayed>. `version` must be the
 * value planLastPlayed returned; if the card has changed since, nothing is done. Undo restores every file exactly.
 */
export async function cleanLastPlayed(drive: Drive, gameIds: string[] | 'all-not-recorded', version: string): Promise<GameFixOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'other' }
  const found = await gather(drive)
  if (found.version !== version) return { status: 'changed' }
  const chosen = gameIds === 'all-not-recorded'
    ? found.candidates.filter((c) => !c.recordedHere)
    : found.candidates.filter((c) => Array.isArray(gameIds) && gameIds.includes(c.gameId))
  if (chosen.length === 0) return { status: 'changed' }
  const labels = new Set(chosen.map((c) => c.partition.label))
  if (labels.size !== 1) return { status: 'failed', reason: 'other' }
  const partition = chosen[0]!.partition

  // One gamelist.xml per console folder, changed for every chosen game in it.
  const byFolder = new Map<string, Candidate[]>()
  for (const c of chosen) byFolder.set(c.folder, [...(byFolder.get(c.folder) ?? []), c])
  const edits: TextEdit[] = []
  for (const [folder, games] of byFolder) {
    const { name, text, original } = found.lists.get(`${partition.mountPath}\u0000${folder}`) ?? { name: null, text: null, original: null }
    if (text === null || name === null || original === null) return { status: 'failed', reason: 'other' }
    let next: string | null = text
    for (const g of games) {
      next = setGameTags(next!, g.rel, [
        { tag: 'playcount', value: null },
        { tag: 'lastplayed', value: null }
      ])
      if (next === null) return { status: 'failed', reason: 'other' }
    }
    if (next === text) continue
    edits.push({ path: `${folder}/${name}`, next: Buffer.from(next!, 'utf8'), expectSha: sha256(original) })
  }
  if (edits.length === 0) return { status: 'changed' }
  const result = await applyEdits(drive, {
    label: partition.label,
    title: `Clear the played history of ${chosen.length} ${chosen.length === 1 ? 'game' : 'games'} on the menu`,
    edits
  })
  if (result.status === 'done') return { status: 'done', undoId: result.changeId }
  if (result.status === 'interrupted') return { status: 'failed', reason: 'other' }
  if (result.reason === 'changed-since-preview') return { status: 'changed' }
  if (result.reason === 'card-removed') return { status: 'failed', reason: 'card-removed' }
  return { status: 'failed', reason: 'other' }
}

// ---- Gathering ----

interface Gathered {
  candidates: Candidate[]
  /** Keyed by "<root>\0<folder>". */
  lists: Map<string, { name: string | null; text: string | null; original: Buffer | null }>
  version: string
}

async function gather(drive: Drive): Promise<Gathered> {
  const lists = new Map<string, { name: string | null; text: string | null; original: Buffer | null }>()
  const candidates: Candidate[] = []
  const shas: string[] = []
  if (!checkDrive(drive).ok) return { candidates, lists, version: emptyVersion() }
  const partitions = gamesPartitions(drive)
  for (const partition of partitions) {
    const root = partition.mountPath!
    const recorded = await recordedGames(root, otherGamesRoots(partitions).get(root) ?? null)
    for (const info of allConsoles()) {
      const folderAbs = join(root, info.folder)
      const names = await readdir(folderAbs).catch(() => null)
      if (names === null) continue
      const name = names.find((n) => n.toLowerCase() === 'gamelist.xml') ?? null
      if (name === null) continue
      const original = await readBytes(join(folderAbs, name))
      const text = original === null ? null : original.toString('utf8')
      lists.set(`${root}\u0000${info.folder}`, { name, text, original })
      if (original === null || text === null || !Buffer.from(text, 'utf8').equals(original)) continue
      shas.push(`${partition.label}/${info.folder}:${sha256(original)}`)
      for (const entry of scanGameList(text)) {
        if (!entry.path || !entry.playcount) continue
        const playCount = Number.parseInt(entry.playcount.value, 10)
        if (!Number.isFinite(playCount) || playCount <= 0) continue
        const rel = entry.path
        const local = `${info.folder}/${rel}`
        const fileInfo = await stat(join(folderAbs, rel)).catch(() => null)
        if (!fileInfo?.isFile()) continue
        const lastRaw = entry.lastplayed?.value ?? null
        const gameId = partitions.length > 1 ? `${partition.label}/${local}` : local
        candidates.push({
          gameId,
          partition,
          folder: info.folder,
          rel,
          title: posix.basename(rel).replace(/\.[^.]*$/, ''),
          playCount,
          lastRaw,
          lastPlayed: parseListDate(lastRaw),
          recordedHere: recorded.has(local)
        })
      }
    }
  }
  candidates.sort((a, b) => (b.lastPlayed ?? -Infinity) - (a.lastPlayed ?? -Infinity) || (a.gameId < b.gameId ? -1 : 1))
  const version = sha256(
    JSON.stringify([
      shas.sort(),
      candidates.map((c) => [c.gameId, c.playCount, c.lastRaw, c.recordedHere])
    ])
  ).slice(0, 32)
  return { candidates, lists, version }
}

function emptyVersion(): string {
  return sha256('none').slice(0, 32)
}

function toPlanGame(c: Candidate): LastPlayedPlan['games'][number] {
  return {
    gameId: c.gameId,
    title: c.title,
    console: consoleInfo(c.folder)?.name ?? c.folder,
    lastPlayed: c.lastPlayed,
    playCount: c.playCount,
    recordedHere: c.recordedHere
  }
}

/** ES writes <lastplayed> as yyyymmddThhmmss. Read as UTC; null when it isn't that shape. */
export function parseListDate(value: string | null): number | null {
  if (!value) return null
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(value.trim())
  if (!m) return null
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]))
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000)
}

/** Game ids (card-relative, such as "snes/Game.sfc") named in the handheld's play records. Untrusted; only the ids are kept. */
async function recordedGames(root: string, otherRoot: string | null): Promise<Set<string>> {
  const out = new Set<string>()
  await addRecordedGames(root, false, out)
  // A record with a root names a game on the other games folder. It counts only for that folder, never this one.
  if (otherRoot !== null) await addRecordedGames(otherRoot, true, out)
  return out
}

/** Adds the games named in the folder's records: plain ones when `rooted` is false, the ones with a root when true. */
async function addRecordedGames(root: string, rooted: boolean, out: Set<string>): Promise<void> {
  for (const name of PLAY_RECORDS) {
    const text = await readTail(join(root, 'rk3326-studio', name))
    if (text === null) continue
    for (const line of text.split(/\r?\n/)) {
      if (!line || line.length > MAX_RECORD_LINE) continue
      try {
        const value = JSON.parse(line) as unknown
        if (value && typeof value === 'object' && typeof (value as { game?: unknown }).game === 'string') {
          const v = value as { game: string; root?: unknown }
          const isRooted = v.root === 'roms' || v.root === 'roms2'
          if (isRooted !== rooted) continue
          if (v.game.length <= 300) out.add(v.game)
        }
      } catch {
        /* a broken line is skipped */
      }
    }
  }
}

async function readTail(path: string): Promise<string | null> {
  try {
    const info = await stat(path)
    if (!info.isFile()) return null
    const start = Math.max(0, info.size - MAX_RECORD_BYTES)
    const handle = await open(path, 'r')
    try {
      const buf = Buffer.alloc(info.size - start)
      const { bytesRead } = await handle.read(buf, 0, buf.length, start)
      return buf.subarray(0, bytesRead).toString('utf8')
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

async function readBytes(path: string): Promise<Buffer | null> {
  try {
    const info = await stat(path)
    if (info.size > MAX_GAMELIST_BYTES) return null
    return await readFile(path)
  } catch {
    return null
  }
}
