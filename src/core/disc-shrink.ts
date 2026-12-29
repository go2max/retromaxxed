import { createReadStream, type Stats } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, rename, rm, stat, statfs, type FileHandle } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { crc32 } from 'node:zlib'
import { allConsoles, type ConsoleInfo } from './consoles'
import { parseCue, planCue, type CueSheet } from './cd-cue'
import { parseGdi, planGdi, type GdiSheet } from './gdi'
import { assessImage, readCue, readImage } from './ps1-disc'
import {
  ChdError,
  estimateChd,
  FRAME_BYTES,
  planDisc,
  SECTOR_BYTES,
  verifyAgainstSource,
  writeChd,
  type DiscPlan,
  type FrameSource
} from './chd'
import { GAMELIST, readGameList, scanDiscSets, walk, type DiscSet, type FileRec, type GameListRead } from './disc-playlists'
import { gamesPartitions } from './scan'
import { checkDrive } from './safety'
import type { Drive } from './types'

/*
 * "Join and shrink": finds PS1-style discs on the card (a .cue with its .bin files, or one raw image with no .cue),
 * checks each one, and works out about how much converting to .chd would save. Reading only. The conversion and the
 * card changes are in the tool (src/main/tools/disc-playlists.ts), through the change engine.
 *
 * A disc is offered only when every check passes. Anything else is listed with its reason, never guessed.
 */

/** Longest disc, in frames, that is converted (about 2 GB of sectors is far more than any disc here). */
export const MAX_DISC_FRAMES = 2 ** 31 / FRAME_BYTES
const CUE_MAX_BYTES = 256 * 1024
/** Games whose discs are measured (sample estimate, disc check) when the card is listed. The rest are checked when run. */
export const MEASURED_GAMES = 100
const PVD_SECTOR = 16
const SYNC = [0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00]
const ISO_MAGIC = [0x01, 0x43, 0x44, 0x30, 0x30, 0x31] // \x01 "CD001"
const MTIME_TOLERANCE_MS = 2000
/** The start of a Dreamcast boot area, as its user data begins. */
const DREAMCAST_HEADER = 'SEGA SEGAKATANA '

export interface ShrinkDisc {
  /** The disc's own file name on the card: the .cue, or the raw image. */
  name: string
  /** Card path inside the games partition, with "/". The disc's .cue (or raw image). */
  rel: string
  /** Name of the .chd that will be made, such as "Game (USA).chd". */
  chdName: string
  /** Card paths (inside the games partition) of the image files, in the sheet's order. Read from these. */
  files: string[]
  /**
   * Every file the disc uses, the .cue first. Each one's size and time are kept from the preview, checked before
   * converting, and these are the files set aside afterwards.
   */
  guards: { rel: string; size: number; mtime: number }[]
  /** Total bytes of the guards. */
  bytes: number
  /** About how big the .chd will be. Null when the disc is refused. */
  estimateBytes: number | null
  sheet: CueSheet | null
  /** How the disc is read: from a .cue sheet, a raw image with no sheet, or a Dreamcast .gdi sheet. */
  kind: 'cue' | 'raw' | 'gdi'
  /** The parsed .gdi sheet, for a Dreamcast disc. Null otherwise. */
  gdi: GdiSheet | null
  plan: DiscPlan | null
  ok: boolean
  reason: string
  /** Plain sentences that are not reasons to refuse. */
  notes: string[]
  /** The sheet text the disc was read from (the .cue or the .gdi), or "" for a raw image. */
  sheetText?: string
}

export interface ShrinkGame {
  /** Unique within one scan, such as "psx|psx/Game (Disc 1).cue#1". Only the tool sees it. */
  key: string
  kind: 'set' | 'single'
  title: string
  consoleName: string
  consoleFolder: string
  /** The console folder's name on the card, letter case kept. */
  folderName: string
  discs: ShrinkDisc[]
  /** Set games: the playlist that would be made, its card path, and whether a join can be made. */
  playlist: string | null
  playlistRel: string | null
  joinOk: boolean
  joinNote: string
  /** The game list the menu entries are changed in, read at preview time. */
  gamelist: GameListRead
  ok: boolean
  reason: string
  bytes: number
  estimateBytes: number | null
  notes: string[]
}

export interface ShrinkScan {
  games: ShrinkGame[]
  notes: string[]
}

/** Consoles whose folder accepts both .cue and .chd, and that aren't arcade machines (their files depend on each other). */
export function shrinkConsoles(): ConsoleInfo[] {
  return allConsoles().filter((c) => c.extensions.includes('.cue') && c.extensions.includes('.chd') && !c.arcade)
}

/** Reads a small text file; null when it is missing, a link, too big or unreadable. */
async function readSmall(abs: string, max: number): Promise<string | null> {
  try {
    const info = await lstat(abs)
    if (!info.isFile() || info.size > max) return null
    return (await readFile(abs, 'utf8')).replace(/^\uFEFF/, '')
  } catch {
    return null
  }
}

/** The card path of a file, from its folder inside the partition, its folder and its name. Always with "/". */
function cardPath(...parts: string[]): string {
  return posix.join(...parts.filter((p) => p !== ''))
}

/** Scans every shrink console on the card. Reads only. */
export async function scanShrink(drive: Drive): Promise<ShrinkScan> {
  const notes: string[] = []
  if (!checkDrive(drive).ok) return { games: [], notes }
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1) {
    notes.push(`Shrinking works on a card with one games partition. This card has ${partitions.length}.`)
    return { games: [], notes }
  }
  const root = partitions[0]!.mountPath!
  const found = await scanDiscSets(drive)
  notes.push(...found.notes)
  const games: ShrinkGame[] = []
  let measured = 0
  const top = await listTop(root)
  for (const info of shrinkConsoles()) {
    const folderName = top.get(info.folder)
    if (!folderName) continue
    const abs = join(root, folderName)
    const files: FileRec[] = []
    if (!(await walk(abs, '', 0, files))) {
      notes.push(`${info.name} couldn\'t be read.`)
      continue
    }
    const gamelist = await readGameList(join(abs, GAMELIST))
    const sets = found.sets.filter((s) => s.consoleName === info.name && s.partition === partitions[0]!.label)
    const inSet = new Set<string>()
    for (const set of sets) for (const d of set.discs) inSet.add(posix.join(set.dir, d).toLowerCase())

    for (const set of sets) {
      // Discs that are already .chd files are the result of an earlier shrink, so they are not offered again.
      // A set is all .cue sheets or all .gdi sheets; a mix is not offered.
      const gdiSet = set.discs.length > 0 && set.discs.every((d) => d.toLowerCase().endsWith('.gdi'))
      if (!gdiSet && set.discs.some((d) => !d.toLowerCase().endsWith('.cue'))) continue
      if (set.state === 'check') {
        notes.push(`${set.title}: check these discs by hand. Not offered.`)
        continue
      }
      const discs: ShrinkDisc[] = []
      for (const name of set.discs) {
        discs.push(
          gdiSet
            ? await prepareGdi(root, folderName, set.dir, name, measured < MEASURED_GAMES)
            : await prepareCue(root, folderName, set.dir, name, measured < MEASURED_GAMES)
        )
      }
      measured++
      games.push(makeGame('set', set.title, info, folderName, discs, set, gamelist))
    }

    const cues = files.filter((f) => f.ext === '.cue' && !inSet.has(f.key))
    const sheets = files.filter((f) => f.ext === '.gdi' && !inSet.has(f.key))
    const referenced = new Set<string>()
    for (const cue of cues) {
      const text = await readSmall(cue.abs, CUE_MAX_BYTES)
      const parsed = text === null ? null : parseCue(text)
      if (parsed?.ok) for (const f of parsed.sheet.files) referenced.add(posix.join(cue.dir, f.name).toLowerCase())
    }
    for (const sheet of sheets) {
      const text = await readSmall(sheet.abs, CUE_MAX_BYTES)
      const parsed = text === null ? null : parseGdi(text)
      if (parsed?.ok) for (const t of parsed.sheet.tracks) referenced.add(posix.join(sheet.dir, t.name).toLowerCase())
    }
    for (const cue of cues) {
      const disc = await prepareCue(root, folderName, cue.dir, cue.name, measured < MEASURED_GAMES)
      measured++
      games.push(makeGame('single', titleOf(cue.name), info, folderName, [disc], null, gamelist))
    }
    for (const sheet of sheets) {
      const disc = await prepareGdi(root, folderName, sheet.dir, sheet.name, measured < MEASURED_GAMES)
      measured++
      games.push(makeGame('single', titleOf(sheet.name), info, folderName, [disc], null, gamelist))
    }
    for (const file of files) {
      if (!['.bin', '.img', '.iso'].includes(file.ext) || !info.extensions.includes(file.ext)) continue
      if (referenced.has(file.key) || inSet.has(file.key)) continue
      if (files.some((f) => f.ext === '.cue' && f.dir === file.dir && f.stem === file.stem)) continue
      const head = await readStart(file.abs, 16)
      if (head === null) continue
      const disc = await prepareRaw(root, folderName, file, head, measured < MEASURED_GAMES)
      measured++
      games.push(makeGame('single', titleOf(file.name), info, folderName, [disc], null, gamelist))
    }
  }
  // A disc whose .chd name is already on the card is refused here, not at the run.
  for (const game of games) {
    game.discs = await Promise.all(
      game.discs.map(async (disc) => {
        if (!disc.ok) return disc
        const chdRel = posix.join(posix.dirname(disc.rel), disc.chdName)
        const taken = await lstat(join(root, ...chdRel.split('/'))).then(
          () => true,
          () => false
        )
        return taken ? { ...disc, ok: false, reason: `A .chd named ${disc.chdName} is already here. Not converted.` } : disc
      })
    )
    if (game.discs.some((d) => !d.ok) && game.ok) {
      game.ok = false
      game.reason = game.discs
        .filter((d) => !d.ok)
        .map((d) => `${d.name}: ${d.reason}`)
        .join(' ')
    }
    game.estimateBytes = game.discs.every((d) => d.estimateBytes !== null) ? game.discs.reduce((n, d) => n + (d.estimateBytes ?? 0), 0) : null
  }
  games.sort((a, b) => a.folderName.localeCompare(b.folderName) || a.title.localeCompare(b.title))
  games.forEach((g, i) => {
    g.key = `${g.consoleFolder}|${g.discs[0]?.rel ?? g.title}|${i + 1}`
  })
  return { games, notes }
}

async function listTop(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  try {
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (entry.isDirectory()) out.set(entry.name.toLowerCase(), entry.name)
    }
  } catch {
    // The console is then reported as not found.
  }
  return out
}

function titleOf(name: string): string {
  return name.replace(/\.[^.]+$/, '').replace(/\s+/g, ' ').trim()
}

async function readStart(abs: string, bytes: number): Promise<Buffer | null> {
  let fh: FileHandle | null = null
  try {
    fh = await open(abs, 'r')
    const buf = Buffer.alloc(bytes)
    const { bytesRead } = await fh.read(buf, 0, bytes, 0)
    return bytesRead === bytes ? buf : null
  } catch {
    return null
  } finally {
    await fh?.close()
  }
}

/** A disc named by a .cue: reads the sheet, checks every file it names, and plans the disc. */
async function prepareCue(root: string, folderName: string, dir: string, name: string, measure = true): Promise<ShrinkDisc> {
  const rel = cardPath(folderName, dir, name)
  const disc = blankDisc(name, rel)
  const text = await readSmall(join(root, ...rel.split('/')), CUE_MAX_BYTES)
  if (text === null) return refuse(disc, "The .cue sheet couldn\'t be read, or it is too big. Not converted.")
  const parsed = parseCue(text)
  if (!parsed.ok) return refuse(disc, parsed.reason)
  const files: string[] = []
  const stats: Stats[] = []
  for (const f of parsed.sheet.files) {
    const fileRel = cardPath(folderName, dir, f.name)
    const st = await lstat(join(root, ...fileRel.split('/'))).catch(() => null)
    if (!st || !st.isFile()) return refuse(disc, `${f.name} is missing. Not converted.`)
    files.push(fileRel)
    stats.push(st)
  }
  const cueStat = await lstat(join(root, ...rel.split('/'))).catch(() => null)
  if (!cueStat || !cueStat.isFile()) return refuse(disc, "The .cue sheet couldn't be read. Not converted.")
  return planAndMeasure(root, { ...disc, sheet: parsed.sheet, sheetText: text }, files, stats, [{ rel, stat: cueStat }], measure)
}

/** A raw single image with no .cue: one track, MODE1 or MODE2 by its sector's mode byte. */
async function prepareRaw(root: string, folderName: string, file: FileRec, head: Buffer, measure = true): Promise<ShrinkDisc> {
  const rel = cardPath(folderName, file.dir, file.name)
  const disc = { ...blankDisc(file.name, rel, `${titleOf(file.name)}.chd`), kind: 'raw' as const }
  const sync = SYNC.every((b, i) => head[i] === b)
  const mode = head[15]
  const type = sync && mode === 1 ? 'MODE1/2352' : sync && mode === 2 ? 'MODE2/2352' : null
  const st = await lstat(file.abs).catch(() => null)
  if (!st || !st.isFile()) return refuse(disc, "This file couldn\'t be read. Not converted.")
  if (type === null) return refuse(disc, 'This file is not a raw CD image (2352-byte sectors). Not converted.')
  const sheet = parseCue(`FILE "${file.name}" BINARY\r\n  TRACK 01 ${type}\r\n    INDEX 01 00:00:00\r\n`)
  if (!sheet.ok) return refuse(disc, 'This file could not be read as a single track. Not converted.')
  return planAndMeasure(root, { ...disc, sheet: sheet.sheet, sheetText: '' }, [rel], [st], [], measure)
}

/** A Dreamcast disc named by a .gdi sheet: reads the sheet, checks every track file it names, and plans the disc. */
async function prepareGdi(root: string, folderName: string, dir: string, name: string, measure = true): Promise<ShrinkDisc> {
  const rel = cardPath(folderName, dir, name)
  const disc = { ...blankDisc(name, rel), kind: 'gdi' as const }
  const text = await readSmall(join(root, ...rel.split('/')), CUE_MAX_BYTES)
  if (text === null) return refuse(disc, "The .gdi sheet couldn't be read, or it is too big. Not converted.")
  const parsed = parseGdi(text)
  if (!parsed.ok) return refuse(disc, `${parsed.reason} Not converted.`)
  const files: string[] = []
  const stats: Stats[] = []
  for (const t of parsed.sheet.tracks) {
    const fileRel = cardPath(folderName, dir, t.name)
    const st = await lstat(join(root, ...fileRel.split('/'))).catch(() => null)
    if (!st || !st.isFile()) return refuse(disc, `${t.name} is missing. Not converted.`)
    files.push(fileRel)
    stats.push(st)
  }
  const sheetStat = await lstat(join(root, ...rel.split('/'))).catch(() => null)
  if (!sheetStat || !sheetStat.isFile()) return refuse(disc, "The .gdi sheet couldn't be read. Not converted.")
  return planAndMeasure(root, { ...disc, gdi: parsed.sheet, sheetText: text }, files, stats, [{ rel, stat: sheetStat }], measure)
}

function blankDisc(name: string, rel: string, chdName = `${titleOf(name)}.chd`): ShrinkDisc {
  return {
    name,
    rel,
    chdName,
    files: [],
    guards: [],
    bytes: 0,
    estimateBytes: null,
    sheet: null,
    kind: 'cue',
    gdi: null,
    plan: null,
    ok: false,
    reason: '',
    notes: []
  }
}

function refuse(disc: ShrinkDisc, reason: string): ShrinkDisc {
  return { ...disc, ok: false, reason, plan: null, estimateBytes: null }
}

/**
 * Plans the disc from its files and sizes, then checks its ISO 9660 header against its size and measures about how
 * big the .chd will be. Reads a little of the card, never writes.
 */
async function planAndMeasure(
  root: string,
  disc: ShrinkDisc,
  files: string[],
  stats: Stats[],
  extra: { rel: string; stat: Stats }[] = [],
  measure = true
): Promise<ShrinkDisc> {
  const guards = [...extra, ...files.map((rel, i) => ({ rel, stat: stats[i]! }))].map((g) => ({
    rel: g.rel,
    size: g.stat.size,
    mtime: g.stat.mtimeMs
  }))
  const withFiles: ShrinkDisc = { ...disc, files, guards, bytes: guards.reduce((n, g) => n + g.size, 0) }
  const sizes = stats.map((s) => s.size)
  const gdrom = disc.kind === 'gdi'
  const planned = gdrom ? planGdi(disc.gdi!, sizes) : planCue(disc.sheet!, sizes)
  if (!planned.ok) return refuse(withFiles, planned.reason)
  let plan: DiscPlan
  try {
    plan = { ...planDisc(planned.tracks), gdrom }
  } catch (error) {
    return refuse(withFiles, error instanceof Error ? error.message : 'The disc could not be planned. Not converted.')
  }
  if (plan.logicalFrames > MAX_DISC_FRAMES) return refuse(withFiles, 'This disc is too big to convert here. Not converted.')
  const source = await openSource(root, files)
  if (source === null) return refuse(withFiles, 'A file of this disc could not be opened. Not converted.')
  try {
    const notes: string[] = []
    // The first track's start is read from the card once: a Dreamcast disc has its header there, a PS1 disc its own.
    const head = await readHead(join(root, ...files[0]!.split('/')), stats[0]!.size)
    if (gdrom) {
      // A Dreamcast disc starts with its boot header in the user data of sector 0 (byte 16 of a raw sector).
      const header = Buffer.from(DREAMCAST_HEADER)
      if (head.length < 16 + header.length || !head.subarray(16, 16 + header.length).equals(header)) {
        return refuse({ ...withFiles, plan }, `${disc.name} doesn't start with the Dreamcast header, so it isn't read as a Dreamcast disc. Not converted.`)
      }
    } else {
      // The disc check (ps1-disc.ts): a PSP game or a cut-off disc is refused and named; the rest are notes.
      let finding
      try {
        finding = assessImage(readImage((offset, length) => head.subarray(offset, offset + length), stats[0]!.size), readCue(sheetText(disc)).problems)
      } catch {
        finding = { verdict: 'cannot-tell' as const, reasons: ["The disc's header couldn't be read, so it was not checked."] }
      }
      if (finding.psp) return refuse({ ...withFiles, plan }, `${disc.name} is a PSP game. It belongs in the psp folder, not here. Not converted.`)
      if (finding.cutOff) return refuse({ ...withFiles, plan }, `${disc.name} is cut off: the file is shorter than its disc says. Not converted.`)
      if (finding.verdict === 'likely-menu' || finding.verdict === 'wont-start') notes.push(`Most likely this disc won't start here: ${finding.reasons.join(' ')}`)
      else if (finding.verdict === 'cannot-tell') notes.push(finding.reasons.join(' ') || "The disc's start couldn't be checked.")
      const iso = await isoCheck(source.read, plan)
      if (iso.problem) return refuse({ ...withFiles, plan }, iso.problem)
      if (iso.note) notes.push(iso.note)
    }
    // The sample is measured for the first games only (MEASURED_GAMES), so a long list stays quick.
    if (!measure) return { ...withFiles, plan, ok: true, reason: '', estimateBytes: null, notes }
    const est = await estimateChd(plan, source.read)
    return { ...withFiles, plan, ok: true, reason: '', estimateBytes: est.bytes, notes }
  } catch (error) {
    if (error instanceof ChdError) return refuse(withFiles, error.message)
    return refuse(withFiles, "The disc couldn\'t be read. Not converted.")
  } finally {
    await source.close()
  }
}

/** The first bytes of a file (enough for the disc check: the header sectors and the start-up file). */
async function readHead(abs: string, size: number): Promise<Buffer> {
  const want = Math.min(size, 8 * 1024 * 1024)
  const fh = await open(abs, 'r')
  try {
    const buf = Buffer.alloc(want)
    let off = 0
    while (off < want) {
      const { bytesRead } = await fh.read(buf, off, want - off, off)
      if (bytesRead === 0) break
      off += bytesRead
    }
    return buf.subarray(0, off)
  } finally {
    await fh.close()
  }
}

/** The .cue text of a disc, when it has one. Raw images have no sheet. */
function sheetText(disc: ShrinkDisc): string {
  return disc.sheetText ?? ''
}

/**
 * Checks one disc in full (the disc check and the size measure), as the run needs before it converts a game the
 * list did not measure. Reads only.
 */
export async function recheckDisc(root: string, disc: ShrinkDisc): Promise<ShrinkDisc> {
  const stats: Stats[] = []
  for (const rel of disc.files) {
    const st = await lstat(join(root, ...rel.split('/'))).catch(() => null)
    if (!st || !st.isFile()) return refuse(disc, `${rel.split('/').pop()} is missing. Not converted.`)
    stats.push(st)
  }
  const extra: { rel: string; stat: Stats }[] = []
  if (disc.sheetText) {
    const cue = await lstat(join(root, ...disc.rel.split('/'))).catch(() => null)
    if (!cue || !cue.isFile()) return refuse(disc, "The .cue sheet couldn't be read. Not converted.")
    extra.push({ rel: disc.rel, stat: cue })
  }
  return planAndMeasure(root, { ...disc, guards: [] }, disc.files, stats, extra, true)
}

/** Opens a disc's files for reading frames. Null when one can't be opened. */
export async function openSource(root: string, files: string[]): Promise<{ read: FrameSource; close: () => Promise<void> } | null> {
  const handles: FileHandle[] = []
  try {
    for (const rel of files) handles.push(await open(join(root, ...rel.split('/')), 'r'))
  } catch {
    for (const h of handles) await h.close().catch(() => {})
    return null
  }
  const read: FrameSource = async (file, start, count) => {
    const buf = Buffer.alloc(count * SECTOR_BYTES)
    const h = handles[file]
    if (!h) throw new ChdError('A file of this disc is missing.')
    let off = 0
    while (off < buf.length) {
      const { bytesRead } = await h.read(buf, off, buf.length - off, start * SECTOR_BYTES + off)
      if (bytesRead === 0) throw new ChdError('A file of this disc is shorter than its sheet says.')
      off += bytesRead
    }
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.length)
  }
  return {
    read,
    close: async () => {
      await Promise.all(handles.map((h) => h.close().catch(() => {})))
    }
  }
}

/**
 * The ISO 9660 check: the volume's size, in its header at sector 16, must not be bigger than the data track.
 * A header that isn't there is a note, not a refusal.
 */
async function isoCheck(read: FrameSource, plan: DiscPlan): Promise<{ problem: string | null; note: string | null }> {
  const track = plan.tracks[0]
  if (!track || track.type === 'AUDIO' || track.frames <= PVD_SECTOR) return { problem: null, note: null }
  const seg = track.segments[0]!
  const sector = await read(seg.file, seg.start + PVD_SECTOR, 1)
  const offset = track.type === 'MODE1_RAW' ? 16 : 24
  const user = sector.subarray(offset)
  if (!ISO_MAGIC.every((b, i) => user[i] === b)) {
    return { problem: null, note: "The disc's ISO 9660 header wasn\'t found where expected, so its size wasn\'t checked against it." }
  }
  const blocks = (user[80] ?? 0) + (user[81] ?? 0) * 256 + (user[82] ?? 0) * 65536 + (user[83] ?? 0) * 16777216
  if (blocks > track.frames) {
    return { problem: 'The disc is shorter than its ISO 9660 header says. It may be cut off, so it was not converted.', note: null }
  }
  return { problem: null, note: null }
}

function makeGame(
  kind: 'set' | 'single',
  title: string,
  info: ConsoleInfo,
  folderName: string,
  discs: ShrinkDisc[],
  set: DiscSet | null,
  gamelist: GameListRead
): ShrinkGame {
  const notes: string[] = []
  for (const d of discs) notes.push(...d.notes)
  let ok = discs.every((d) => d.ok)
  let reason = discs
    .filter((d) => !d.ok)
    .map((d) => (d.reason.startsWith(d.name) ? d.reason : `${d.name}: ${d.reason}`))
    .join(' ')
  if (gamelist.status === 'unreadable') {
    ok = false
    reason = `${folderName}/gamelist.xml couldn\'t be read, so the menu entries can\'t be changed safely. Not converted.`
  }
  const bytes = discs.reduce((n, d) => n + d.bytes, 0)
  const estimate = discs.every((d) => d.estimateBytes !== null) ? discs.reduce((n, d) => n + (d.estimateBytes ?? 0), 0) : null
  let joinOk = false
  let joinNote = ''
  if (kind === 'set' && set) {
    if (set.state === 'ready') {
      joinOk = true
      joinNote = `Makes ${set.playlist}, which lists the discs in order.`
    } else joinNote = `${set.playlist} is already here, so it can\'t be made again. Not changed.`
  }
  return {
    key: '',
    kind,
    title,
    consoleName: info.name,
    consoleFolder: info.folder,
    folderName,
    discs,
    playlist: set ? set.playlist : null,
    playlistRel: set ? cardPath(folderName, set.dir, set.playlist) : null,
    joinOk,
    joinNote,
    gamelist,
    ok,
    reason,
    bytes,
    estimateBytes: estimate,
    notes
  }
}

/**
 * Converts one disc to a local .chd file, reading the card through handles. The card's files must still match the
 * preview. The copy is checked against the source before it is kept. On any failure the partial file is removed.
 */
export async function convertDisc(
  root: string,
  disc: ShrinkDisc,
  localPath: string,
  options: {
    signal?: AbortSignal
    onProgress?: (done: number, total: number) => void
    /** Tests only: runs after the copy is written and before it is checked. */
    afterWrite?: (partPath: string) => Promise<void>
  }
): Promise<{ ok: true; bytes: number; crc32: number } | { ok: false; reason: string }> {
  if (!disc.plan) return { ok: false, reason: disc.reason || 'Not converted.' }
  const part = `${localPath}.part`
  const source = await openSource(root, disc.files)
  if (source === null) return { ok: false, reason: 'A file of this disc could not be opened. The card was not changed.' }
  try {
    for (const g of disc.guards) {
      const st = await lstat(join(root, ...g.rel.split('/'))).catch(() => null)
      if (!st || !st.isFile() || st.size !== g.size || Math.abs(st.mtimeMs - g.mtime) > MTIME_TOLERANCE_MS) {
        return { ok: false, reason: 'The disc changed after the preview. Not converted.' }
      }
    }
    await writeChd(disc.plan, source.read, part, {
      signal: options.signal,
      onProgress: (p) => options.onProgress?.(p.framesDone, p.framesTotal)
    })
    await options.afterWrite?.(part)
    const checked = await verifyAgainstSource(part, disc.plan, source.read, (d, t) => options.onProgress?.(d, t))
    if (!checked.ok) {
      await rm(part, { force: true })
      return { ok: false, reason: checked.reason }
    }
    await rename(part, localPath)
    const info = await stat(localPath)
    return { ok: true, bytes: info.size, crc32: await crcOf(localPath) }
  } catch (error) {
    await rm(part, { force: true }).catch(() => {})
    if (options.signal?.aborted) return { ok: false, reason: 'Cancelled. The card was not changed.' }
    if (error instanceof ChdError) return { ok: false, reason: error.message }
    return { ok: false, reason: "The disc couldn\'t be converted. The card was not changed." }
  } finally {
    await source.close()
  }
}

/** CRC-32 of a file, read in pieces so a large file never sits in memory. */
export async function crcOf(abs: string): Promise<number> {
  let crc = 0
  for await (const chunk of createReadStream(abs, { highWaterMark: 1024 * 1024 })) {
    crc = crc32(chunk as Buffer, crc)
  }
  return crc >>> 0
}

/** Free bytes on the volume that holds a path. */
export async function freeBytes(path: string): Promise<number> {
  const s = await statfs(path)
  return Number(s.bavail) * Number(s.bsize)
}

/** A folder on the computer for this run's copies. The tag is made by the caller and holds no card names. */
export async function makeWorkFolder(base: string, tag: string): Promise<string> {
  const dir = join(base, 'shrink-work', tag)
  await mkdir(dir, { recursive: true })
  return dir
}

/** The game list read for a folder, used again when the menu entries are changed. */
export function gamelistRel(folderName: string): string {
  return cardPath(folderName, GAMELIST)
}
