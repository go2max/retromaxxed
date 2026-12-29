/**
 * Finds the same game twice in one console folder on the card, with the time each copy's save was last written. Reads
 * only. The keep-one-in-the-menu change is built here too, as a gamelist.xml text edit for changes.ts to apply.
 */
import { lstat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { readGameList, hideInList } from './disc-playlists'
import { readLibrary } from './library'
import { gamesPartitions } from './scan'
import { checkDrive } from './safety'
import { isSaveFileName } from './saves'
import { groupSameTitles, sameTitleWords, type SameTitleGroup } from './same-title'
import type { Drive } from './types'

export interface SameTitleView {
  console: string
  group: SameTitleGroup
  words: ReturnType<typeof sameTitleWords>
  /** Game ids of the copies, in the same order as group.members. */
  ids: string[]
}

/** Every group of two or more copies on the card. Empty when the card can't be read. */
export async function findSameTitles(drive: Drive): Promise<SameTitleView[]> {
  if (!checkDrive(drive).ok) return []
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1 || !partitions[0]!.mountPath) return []
  const root = partitions[0]!.mountPath!
  const library = await readLibrary(drive)
  const byConsole = new Map<string, typeof library.games>()
  for (const g of library.games) byConsole.set(g.consoleFolder, [...(byConsole.get(g.consoleFolder) ?? []), g])
  const out: SameTitleView[] = []
  for (const [consoleFolder, games] of byConsole) {
    const entries: { fileName: string; savedAt: number | null; id: string }[] = []
    for (const g of games) {
      if (!g.fileName || g.fileName.startsWith('._')) continue
      const savedAt = await newestSave(root, g.id)
      entries.push({ fileName: g.fileName, savedAt, id: g.id })
    }
    const groups = groupSameTitles(entries.map((e) => ({ fileName: e.fileName, savedAt: e.savedAt })))
    for (const group of groups) {
      const ids = group.members.map((m) => entries.find((e) => e.fileName === m.fileName)?.id ?? '')
      out.push({ console: consoleFolder, group, words: sameTitleWords(group), ids })
    }
  }
  return out
}

/** The newest modification time of a save file beside the game, or null when it has none. Links are not followed. */
async function newestSave(root: string, gameId: string): Promise<number | null> {
  const dir = posix.dirname(gameId)
  const stem = posix.basename(gameId).replace(/\.[^.]+$/, '')
  const folder = `${root}/${dir === '.' ? '' : dir + '/'}`.replace(/\/$/, '')
  let newest: number | null = null
  for (const ext of ['srm', 'sav', 'mcr', 'mcd', 'eep', 'fla', 'sra', 'dsv', 'nv', 'hi', 'mpk']) {
    const path = `${folder}/${stem}.${ext}`
    const info = await lstat(path).catch(() => null)
    if (info && info.isFile() && isSaveFileName(`${stem}.${ext}`)) newest = Math.max(newest ?? 0, info.mtimeMs)
  }
  return newest
}

export type KeepOutcome = { ok: true; text: string; path: string; expectSha: string; next: Buffer } | { ok: false; reason: string }

/**
 * The gamelist.xml edit that hides one copy in the menu. Nothing else is changed. Refused when the copy has no entry
 * in gamelist.xml, since hiding then does nothing.
 */
export async function hideCopyEdit(root: string, consoleFolder: string, hideRel: string): Promise<KeepOutcome> {
  const abs = `${root}/${consoleFolder}/gamelist.xml`
  const read = await readGameList(abs)
  if (read.status === 'missing') return { ok: false, reason: 'There is no gamelist.xml in this folder, so hiding is not possible. Nothing changed.' }
  if (read.status === 'unreadable') return { ok: false, reason: "gamelist.xml couldn't be read. Nothing changed." }
  const result = hideInList(read.text, [hideRel])
  if (result.hidden.length === 0) return { ok: false, reason: 'That copy has no menu entry to hide, or it is hidden already. Nothing changed.' }
  return {
    ok: true,
    text: result.text,
    path: `${consoleFolder}/gamelist.xml`,
    expectSha: createHash('sha256').update(read.raw).digest('hex'),
    next: Buffer.from(result.text, 'utf8')
  }
}

