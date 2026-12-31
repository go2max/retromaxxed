/**
 * "Let games rest" (issue #357, part 2). Two parts on one page:
 *   - On the card: the person ticks games. Each one is copied to a folder on this computer, read back, and checked
 *     by SHA-256. Only then one change sets the game file aside on the card and takes its <game> block out of
 *     gamelist.xml. Saves and pictures stay where they are. The room is freed only by the existing "Free up" step.
 *   - Resting on this computer: each record is read back strictly. Bringing a game back checks its checksum first,
 *     never writes over a file, and keeps a newer entry for that path if the list already has one.
 *
 * The window sends plan ids and list numbers only. Card paths and computer folders are never sent out.
 */
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, readdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { applyEdits, applyRename, applyStreamedFiles, newChangeGroup, undoChange, type RenameMoveIn, type RenameTextIn } from '../../core/changes'
import { freeBytesOf } from '../../core/archives'
import { consoleInfo } from '../../core/consoles'
import { readHandheldReport } from '../../core/handheld'
import { handheldClockAgrees } from '../../core/play'
import { fileCrcAndSize } from '../../core/game-save-zip'
import { scanGameList, type GameListEntry } from '../../core/gamelist-edit'
import { gamesPartitions } from '../../core/scan'
import { checkDrive } from '../../core/safety'
import {
  addBlock,
  findGameBlock,
  readRecord,
  recordFileName,
  removeBlocks,
  safeName,
  suggestRest,
  RECORD_FORMAT,
  type RestRecord
} from '../../core/resting'
import type { MainTool, ToolAction } from '../../core/tool-types'
import type { Drive, Partition } from '../../core/types'

/** Most games one scan lists. Past this the rest are not shown, and the window says so. */
const MAX_GAMES = 5000
/** Most games one rest or bring back may take. */
const MAX_CHOSEN = 500
/** Room kept free on the card and on the computer after a copy. */
const KEPT_FREE = 64 * 1024 * 1024
/** Largest gamelist.xml read. */
const MAX_LIST_BYTES = 8 * 1024 * 1024
/** Folders never rested: program folders, discs and their sheets, and PSP (its saves are kept elsewhere). */
const SKIP_FOLDERS = new Set(['psp'])
const SKIP_ENDINGS = new Set(['.m3u', '.cue', '.gdi', '.chd', '.bin', '.iso', '.cso', '.pbp', '.img', '.toc', '.ccd', '.mdf'])

interface Listed {
  id: number
  console: string
  /** Card path with "/" between parts. Never sent to the window. */
  rel: string
  /** The list's card path, "console/gamelist.xml". */
  listRel: string
  name: string
  bytes: number
  mtimeMs: number
  listSha: string
  lastPlayed: string | null
}

interface Resting {
  id: number
  record: RestRecord
  /** Computer path of the record file. Never sent to the window. */
  recordPath: string
}

interface Session {
  planId: string
  partition: Partition
  games: Listed[]
  /** The computer's rest folder, from the last "resting" look. Never sent out. */
  restFolder: string | null
  resting: Resting[]
}

const sessions = new Map<string, Session>()

function partitionOf(drive: Drive): Partition | null {
  const parts = gamesPartitions(drive)
  return parts.length === 1 && parts[0]!.mountPath ? parts[0]! : null
}

function sha256Of(text: string | Buffer): string {
  return createHash('sha256').update(text).digest('hex')
}

async function sha256File(abs: string, signal: AbortSignal): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(abs, { highWaterMark: 1024 * 1024 })) {
    if (signal.aborted) throw new Error('cancelled')
    hash.update(chunk as Buffer)
  }
  return hash.digest('hex')
}

/** A card path as "a/b/c". Never built with join: card paths use "/" on every system. */
function cardRel(...parts: string[]): string {
  return parts.join('/')
}

/** Whether a path exists on the card. Ordinary absence is "no"; any other problem is an error, not "no". */
async function cardHas(abs: string): Promise<boolean> {
  try {
    await lstat(abs)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** Reads one gamelist.xml. Null when it can't be read or is too big: those games are not listed, never "empty". */
async function readList(abs: string): Promise<string | null> {
  const info = await lstat(abs).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? 'missing' : null))
  if (info === 'missing') return ''
  if (info === null || !info.isFile() || info.size > MAX_LIST_BYTES) return null
  return readFile(abs, 'utf8').catch(() => null)
}

const scan: ToolAction = async (context) => {
  const safe = checkDrive(context.drive)
  if (!safe.ok) return { status: 'refused', reason: safe.reason }
  const part = partitionOf(context.drive)
  if (!part) return { status: 'refused', reason: "The games partition couldn't be found, so nothing is listed." }
  const root = part.mountPath!
  const notes: string[] = []
  const games: Listed[] = []
  const lastPlayed: { name: string; lastPlayed: string | null }[] = []
  const folders = await readdir(root, { withFileTypes: true }).catch(() => null)
  if (folders === null) return { status: 'refused', reason: "The games partition couldn't be read." }
  for (const folder of folders.sort((a, b) => a.name.localeCompare(b.name))) {
    if (context.signal.aborted) throw new Error('cancelled')
    if (!folder.isDirectory() || folder.name.startsWith('.')) continue
    const info = consoleInfo(folder.name)
    if (!info || info.arcade || info.noUnpack || SKIP_FOLDERS.has(info.folder)) continue
    const listRel = cardRel(folder.name, 'gamelist.xml')
    const text = await readList(`${root}/${listRel}`)
    if (text === null) {
      notes.push(`${info.name}: its game list couldn't be read, so its games are not listed.`)
      continue
    }
    if (text === '') continue
    const listSha = sha256Of(text)
    for (const entry of scanGameList(text)) {
      if (games.length >= MAX_GAMES) {
        notes.push(`Only the first ${MAX_GAMES.toLocaleString()} games are listed.`)
        break
      }
      if (!safeName(entry.path)) continue
      const ext = entry.path.slice(entry.path.lastIndexOf('.')).toLowerCase()
      if (entry.path.lastIndexOf('.') <= 0 || SKIP_ENDINGS.has(ext)) continue
      const rel = cardRel(folder.name, entry.path)
      const st = await lstat(`${root}/${rel}`).catch(() => null)
      if (st === null || !st.isFile()) continue
      const id = games.length
      const played = entry.lastplayed?.value ?? null
      games.push({
        id,
        console: info.name,
        rel,
        listRel,
        name: entry.path,
        bytes: st.size,
        mtimeMs: st.mtimeMs,
        listSha,
        lastPlayed: played
      })
      lastPlayed.push({ name: String(id), lastPlayed: played })
    }
  }
  const planId = randomBytes(8).toString('hex')
  const prev = sessions.get(context.drive.id)
  sessions.set(context.drive.id, { planId, partition: part, games, restFolder: prev?.restFolder ?? null, resting: [] })
  const report = await readHandheldReport(context.drive).catch(() => null)
  const clockAgrees = handheldClockAgrees(report, Date.now())
  const suggestion = suggestRest(
    games.map((g) => ({ name: String(g.id), lastPlayed: g.lastPlayed })),
    Date.now(),
    clockAgrees
  )
  return {
    status: 'ok',
    planId,
    games: games.map((g) => ({ id: g.id, console: g.console, name: g.name, bytes: g.bytes })),
    totalBytes: games.reduce((sum, g) => sum + g.bytes, 0),
    suggestions: suggestion.names.map((n) => Number(n)),
    suggestionWhy: suggestion.why,
    notes
  }
}

/** Numbers from the window: unique, whole, within range, and at most MAX_CHOSEN. */
function parseIds(raw: unknown, count: number): number[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_CHOSEN) return null
  const out: number[] = []
  for (const v of raw) {
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v >= count) return null
    if (out.includes(v)) return null
    out.push(v)
  }
  return out
}

/** Re-checks each chosen game against the scan: same size and time, and the list unchanged. */
async function stillAsScanned(root: string, chosen: Listed[]): Promise<string | null> {
  const listShas = new Map<string, string>()
  for (const g of chosen) {
    const st = await lstat(`${root}/${g.rel}`).catch(() => null)
    if (st === null || !st.isFile() || st.size !== g.bytes || Math.abs(st.mtimeMs - g.mtimeMs) > 2000) return `${g.name} has changed since the scan. Scan again.`
    if (!listShas.has(g.listRel)) {
      const text = await readList(`${root}/${g.listRel}`)
      if (text === null) return 'A game list has changed or can no longer be read. Scan again.'
      listShas.set(g.listRel, sha256Of(text))
    }
    if (listShas.get(g.listRel) !== g.listSha) return 'A game list has changed since the scan. Scan again.'
  }
  return null
}

/** Removes files this call made on the computer, and nothing else. */
async function undoCopies(made: string[]): Promise<void> {
  for (const p of made) await rm(p, { force: true }).catch(() => undefined)
}

const rest: ToolAction = async (context, args) => {
  const safe = checkDrive(context.drive)
  if (!safe.ok) return { status: 'refused', reason: safe.reason }
  const session = sessions.get(context.drive.id)
  const a = args as { planId?: unknown; ids?: unknown } | null
  if (!session || typeof a?.planId !== 'string' || a.planId !== session.planId) return { status: 'refused', reason: 'Scan again first. The card may have changed.' }
  const ids = parseIds(a.ids, session.games.length)
  if (ids === null) return { status: 'refused', reason: 'Choose games from the list first.' }
  const root = session.partition.mountPath!
  const chosen = ids.map((i) => session.games[i]!)
  const changed = await stillAsScanned(root, chosen)
  if (changed !== null) return { status: 'refused', reason: changed }

  // Each game's entry must be in its list exactly once, now, or the change would take out the wrong text.
  const blocks = new Map<string, GameListEntry[]>()
  const listTexts = new Map<string, string>()
  const found: { game: Listed; block: string; entry: GameListEntry }[] = []
  for (const g of chosen) {
    let text = listTexts.get(g.listRel)
    if (text === undefined) {
      text = (await readList(`${root}/${g.listRel}`)) ?? ''
      listTexts.set(g.listRel, text)
    }
    const f = findGameBlock(text, g.name)
    if (!f.ok) return { status: 'refused', reason: `${g.name} ${f.reason}, so nothing was rested.` }
    found.push({ game: g, block: f.block, entry: f.entry })
    blocks.set(g.listRel, [...(blocks.get(g.listRel) ?? []), f.entry])
  }

  const picked = await context.askOpen([], { folder: true })
  if (picked.length === 0) return { status: 'cancelled' }
  const restFolder = picked[0]!
  const total = chosen.reduce((s, g) => s + g.bytes, 0)
  const free = await freeBytesOf(restFolder)
  if (free === null || free < total + KEPT_FREE) {
    return { status: 'refused', reason: `The folder on this computer needs ${mb(total + KEPT_FREE)} free, and it has ${free === null ? 'no room it can read' : mb(free)}. Nothing was rested.` }
  }
  session.restFolder = restFolder

  // 1. Copy each game to the computer, read it back, and check the checksum. Nothing on the card has changed yet.
  const made: string[] = []
  const records: { path: string; body: string }[] = []
  let madeRecordsDir = false
  try {
    if (context.signal.aborted) throw new Error('cancelled')
    if (!(await lstat(`${restFolder}/records`).catch(() => null))) madeRecordsDir = true
    await mkdir(`${restFolder}/records`, { recursive: true })
    for (const { game } of found) {
      if (context.signal.aborted) throw new Error('cancelled')
      const dirId = game.rel.split('/')[0]!
      const dest = `${restFolder}/${dirId}/${game.name}`
      await mkdir(`${restFolder}/${dirId}`, { recursive: true })
      const sourceSha = await sha256File(`${root}/${game.rel}`, context.signal)
      // The copy is made with 'wx': a file already there is never written over. If this run opened the new file and the
      // copy then broke off, the half file is removed here. A file this run did not open (EEXIST) is never touched.
      let opened = false
      const out = createWriteStream(dest, { flags: 'wx' })
      out.on('open', () => { opened = true })
      try {
        await pipeline(createReadStream(`${root}/${game.rel}`, { highWaterMark: 1024 * 1024 }), out)
      } catch (copyError) {
        if (opened) await rm(dest, { force: true }).catch(() => undefined)
        throw copyError
      }
      made.push(dest)
      const copySha = await sha256File(dest, context.signal)
      const copyStat = await lstat(dest)
      if (copySha !== sourceSha || copyStat.size !== game.bytes) throw new Error('checksum')
      const record: RestRecord = {
        format: RECORD_FORMAT,
        console: dirId,
        name: game.name,
        bytes: game.bytes,
        sha256: sourceSha,
        list: game.listRel,
        block: found.find((f) => f.game === game)!.block,
        restedAt: new Date().toISOString()
      }
      const recordPath = `${restFolder}/records/${recordFileName(sha256Of(game.rel))}`
      records.push({ path: recordPath, body: JSON.stringify(record, null, 2) })
    }
    for (const r of records) {
      await writeFile(r.path, r.body, { flag: 'wx' })
      made.push(r.path)
    }
  } catch (error) {
    await undoCopies(made)
    if (madeRecordsDir) await rmdir(`${restFolder}/records`).catch(() => undefined)
    // A name already in the folder is refused, never written over. Only a real read-back mismatch says so.
    const why = context.signal.aborted || (error as Error).message === 'cancelled'
      ? 'Cancelled.'
      : (error as NodeJS.ErrnoException).code === 'EEXIST'
        ? 'A file with the same name is already in that folder, so nothing was copied over it. Choose another folder. The copies made in this run were removed.'
        : 'A copy on this computer could not be read back the same. The copies were removed.'
    return { status: 'failed', message: `${why} Nothing on the card was changed.` }
  }

  // 2. One change on the card: every file set aside, and each list's blocks taken out, with one Undo.
  const archiveId = `rest-${randomBytes(6).toString('hex')}`
  const moves: RenameMoveIn[] = chosen.map((g) => ({
    from: g.rel,
    to: `.rk3326-studio/archive/${archiveId}/${g.rel}`,
    expectSize: g.bytes,
    expectMtimeMs: g.mtimeMs
  }))
  const edits: RenameTextIn[] = []
  for (const [listRel, entries] of blocks) {
    const text = listTexts.get(listRel)!
    edits.push({ path: listRel, next: Buffer.from(removeBlocks(text, entries), 'utf8'), expectSha: sha256Of(text) })
  }
  const title = `Rested ${chosen.length} ${chosen.length === 1 ? 'game' : 'games'} on this computer`
  const outcome = await context.change(() => applyRename(context.drive, { label: null, title, moves, edits }, (p) => context.progress(p.done, p.total)))
  if (outcome.status === 'done') {
    await context.record({ action: 'set-aside', title, items: chosen.map((g) => ({ name: g.name, console: g.console })), result: 'done' })
    session.games = session.games.filter((g) => !chosen.includes(g))
    return {
      status: 'done',
      rested: chosen.length,
      message: `${chosen.length === 1 ? '1 game' : `${chosen.length} games`} rested on this computer. Their files are set aside on the card, so no space is freed yet. To free the space, move the card's .rk3326-studio folder to your computer. After that, History can't put them back.`
    }
  }
  if (outcome.status === 'interrupted') {
    await context.record({ action: 'set-aside', title, items: chosen.map((g) => ({ name: g.name, console: g.console })), result: 'partly' })
    return { status: 'partly', message: 'Some files could not be put back on the card. Open History and press Undo on this change to finish.' }
  }
  // The card did not change: remove the copies this call made.
  await undoCopies(made)
  return { status: 'failed', message: 'The card changed while the games were being set aside, so nothing was changed. The copies on this computer were removed.' }
}

/** Reads the rest folder's records. Each is read strictly; a damaged one is counted, never used. */
const resting: ToolAction = async (context) => {
  const safe = checkDrive(context.drive)
  if (!safe.ok) return { status: 'refused', reason: safe.reason }
  const part = partitionOf(context.drive)
  if (!part) return { status: 'refused', reason: "The games partition couldn't be found." }
  const picked = await context.askOpen([], { folder: true })
  if (picked.length === 0) return { status: 'cancelled' }
  const restFolder = picked[0]!
  const dir = `${restFolder}/records`
  const names = await readdir(dir).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? [] : null))
  if (names === null) return { status: 'refused', reason: "The rest folder's records couldn't be read. Nothing is shown." }
  const list: Resting[] = []
  let damaged = 0
  for (const name of names.filter((n) => /^[0-9a-f]{32}\.json$/.test(n)).slice(0, MAX_GAMES)) {
    const recordPath = `${dir}/${name}`
    const info = await lstat(recordPath).catch(() => null)
    if (info === null || !info.isFile()) {
      damaged++
      continue
    }
    const raw = await readFile(recordPath, 'utf8').catch(() => null)
    const read = raw === null ? { ok: false as const, reason: 'not readable' } : readRecord(raw)
    if (!read.ok) {
      damaged++
      continue
    }
    list.push({ id: list.length, record: read.record, recordPath })
  }
  const prev = sessions.get(context.drive.id)
  const planId = randomBytes(8).toString('hex')
  sessions.set(context.drive.id, { planId, partition: part, games: prev?.games ?? [], restFolder, resting: list })
  const root = part.mountPath!
  const rows = []
  for (const r of list) {
    rows.push({
      id: r.id,
      console: consoleInfo(r.record.console)?.name ?? r.record.console,
      name: r.record.name,
      bytes: r.record.bytes,
      restedAt: r.record.restedAt,
      onCard: await cardHas(`${root}/${r.record.console}/${r.record.name}`)
    })
  }
  return { status: 'ok', planId, rows, damaged, totalBytes: list.reduce((s, r) => s + r.record.bytes, 0) }
}

/** Brings resting games back: checksum first, room checked, never over a file, one Undo for the two parts. */
const back: ToolAction = async (context, args) => {
  const safe = checkDrive(context.drive)
  if (!safe.ok) return { status: 'refused', reason: safe.reason }
  const session = sessions.get(context.drive.id)
  const a = args as { planId?: unknown; ids?: unknown } | null
  if (!session || !session.restFolder || typeof a?.planId !== 'string' || a.planId !== session.planId) {
    return { status: 'refused', reason: 'Look at the resting games again first.' }
  }
  const ids = parseIds(a.ids, session.resting.length)
  if (ids === null) return { status: 'refused', reason: 'Choose games from the list first.' }
  const part = partitionOf(context.drive)
  if (!part) return { status: 'refused', reason: "The games partition couldn't be found." }
  const root = part.mountPath!
  const restFolder = session.restFolder
  const chosen = ids.map((i) => session.resting[i]!)
  const total = chosen.reduce((s, r) => s + r.record.bytes, 0)
  const freeNow = await freeBytesOf(root)
  if (freeNow === null || freeNow < total + KEPT_FREE) return { status: 'refused', reason: `The card needs ${mb(total + KEPT_FREE)} free to bring these back. Nothing was changed.` }

  const copies: { path: string; bytes: number; crc32: number; open: () => Promise<AsyncIterable<Uint8Array>> }[] = []
  const resumed: string[] = []
  const inserts: { listRel: string; block: string; path: string }[] = []
  for (const r of chosen) {
    const { record } = r
    const computer = `${restFolder}/${record.console}/${record.name}`
    const st = await lstat(computer).catch(() => null)
    if (st === null || !st.isFile() || st.size !== record.bytes) return { status: 'refused', reason: `${record.name} on this computer is missing or has another size. Nothing was brought back.` }
    const sha = await sha256File(computer, context.signal).catch(() => null)
    if (sha === null || sha !== record.sha256) return { status: 'refused', reason: `${record.name} on this computer does not match its checksum. Nothing was brought back.` }
    const target = `${root}/${record.console}/${record.name}`
    if (!(await cardHas(`${root}/${record.console}`))) return { status: 'refused', reason: `${record.console} is not a folder on the card. Nothing was brought back.` }
    const rel = `${record.console}/${record.name}`
    inserts.push({ listRel: record.list, block: record.block, path: record.name })
    if (await cardHas(target)) {
      // An earlier try copied the file and stopped before the list. Finish that: only the list entry is still missing.
      // Anything else on the card under this name is left alone.
      const cardSha = await sha256File(target, context.signal).catch(() => null)
      const cardSize = (await lstat(target)).size
      if (cardSha !== record.sha256 || cardSize !== record.bytes) return { status: 'refused', reason: `${record.name} is already on the card, and it is not the game that was rested. Nothing was brought back.` }
      resumed.push(record.name)
      continue
    }
    const crc = await fileCrcAndSize(computer)
    copies.push({
      path: rel,
      bytes: record.bytes,
      crc32: crc.crc32,
      open: async () => {
        const again = await lstat(computer)
        if (!again.isFile() || again.size !== record.bytes) throw new Error('changed')
        return createReadStream(computer, { highWaterMark: 1024 * 1024 })
      }
    })
  }

  // The list: one edit per list. A list that already has an entry for the path keeps its newer entry.
  const listEdits: RenameTextIn[] = []
  const kept: string[] = []
  const byList = new Map<string, { block: string; name: string }[]>()
  for (const i of inserts) byList.set(i.listRel, [...(byList.get(i.listRel) ?? []), { block: i.block, name: i.path }])
  for (const [listRel, items] of byList) {
    let text = (await readList(`${root}/${listRel}`)) ?? null
    if (text === null) return { status: 'refused', reason: 'A game list on the card could not be read. Nothing was brought back.' }
    const before = sha256Of(text)
    let changed = false
    for (const item of items) {
      if (scanGameList(text).some((e) => e.path === item.name)) {
        kept.push(item.name)
        continue
      }
      const next = addBlock(text, item.block)
      if (next === null) return { status: 'refused', reason: `${listRel} has no end tag, so nothing was brought back.` }
      text = next
      changed = true
    }
    if (changed) listEdits.push({ path: listRel, next: Buffer.from(text, 'utf8'), expectSha: before })
  }

  if (copies.length === 0 && listEdits.length === 0) return { status: 'refused', reason: 'These games are already back on the card. Nothing was changed.' }
  const title = `Brought back ${chosen.length} ${chosen.length === 1 ? 'game' : 'games'} from this computer`
  const group = copies.length > 0 && listEdits.length > 0 ? newChangeGroup(title, 2) : null
  // The file goes first, then the list: the card never has a list entry without its file.
  // If the app stops between the two, the next try sees the file and only adds the entry.
  const first = copies.length === 0 ? { status: 'done' as const, changeId: '' } : await context.change(() =>
    applyStreamedFiles(
      { ...context.drive, partitions: [part] },
      copies.map((c) => ({ path: c.path, bytes: c.bytes, crc32: c.crc32, open: c.open })),
      title,
      (p) => context.progress(p.done, p.total),
      context.signal,
      [],
      group?.tag(0)
    )
  )
  if (first.status !== 'done') {
    await context.record({ action: 'add', title, items: chosen.map((r) => ({ name: r.record.name, console: r.record.console })), result: 'failed' })
    return { status: 'failed', message: 'The games could not be copied back, so nothing was changed on the card.' }
  }
  if (listEdits.length > 0) {
    const second = await context.change(() => applyEdits(context.drive, { label: null, title, edits: listEdits, group: group?.tag(1) }))
    if (second.status !== 'done') {
      // Put the copied files back again, so the card is as it was.
      if (first.changeId !== '') await context.change(() => undoChange(context.drive, first.changeId))
      return { status: 'failed', message: 'The game list could not be changed, so the copied files were taken back. Nothing was brought back.' }
    }
  }
  await context.record({ action: 'add', title, items: chosen.map((r) => ({ name: r.record.name, console: r.record.console })), result: 'done' })
  const keptNote = kept.length > 0 ? ` The card's list already had an entry for ${kept.length === 1 ? 'one game' : `${kept.length} games`}, which is newer, so it was kept.` : ''
  return { status: 'done', brought: chosen.length, message: `${chosen.length === 1 ? '1 game' : `${chosen.length} games`} brought back.${keptNote} Undo in History puts them back to resting.` }
}

function mb(bytes: number): string {
  return bytes < 1e6 ? `${Math.max(1, Math.ceil(bytes / 1e3))} KB` : bytes < 1e9 ? `${Math.ceil(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`
}

export const tool: MainTool = {
  id: 'rest-games',
  actions: { scan, rest, resting, back }
}
