/**
 * Plans copying the person's own game files from the computer into the console folders on the card.
 *
 * This file only decides. It never reads the card's contents beyond what the caller passes in, and never copies.
 * The tool copies with applyStreamedFiles in changes.ts, so History can undo the copy.
 *
 * Choices are made per file type: a .bin the person picks as "3do" goes to 3do for every .bin in that batch.
 * Files that belong together (a .cue and the tracks it names, a .gdi and its tracks, an .m3u and its discs) go
 * together or not at all. Nothing is guessed from a name: a file type that more than one console uses needs a choice.
 */
import { extname } from 'node:path'
import { FAT_MAX_FILE, nameProblem } from './archives'
import { fileRefusal } from './changes'
import { allConsoles, consoleInfo, type ConsoleInfo } from './consoles'
import { describeName } from './duplicates'
import { kindOfName } from './safe-check'

/** Free space the card keeps after an import, so it is never left completely full. */
export const FULL_CARD_BYTES = 64 * 1024 * 1024
/** Sheets (.cue, .gdi, .m3u) are read as text only up to this size. */
export const MAX_SHEET_BYTES = 1024 * 1024
/** Most files one import may take. */
export const MAX_IMPORT_FILES = 1000

export interface IncomingFile {
  /** The file's name only, from the computer. Untrusted text. */
  name: string
  /**
   * The console folder named by a folder the file was dropped in (games-drop.ts), or null. Used only when several
   * consoles share the file's type: then it decides, after the person's choice for the type.
   */
  folderHint?: string | null
  /**
   * The console the file's contents say it is (game-contents.ts): one kind of game inside a zip, or a PlayStation disc.
   * Used only when several consoles share the file's type, after the person's choice and before the folder name.
   */
  contentFolder?: string | null
  bytes: number
  /** Text of a sheet (.cue, .gdi, .m3u), or null when it is not one, or too big, or couldn't be read. */
  text: string | null
  /** True when the file is a link. Links are never copied. */
  link: boolean
  /** True when the computer wouldn't let this app read the file. Such a file is never copied. */
  unreadable?: boolean
  /**
   * The completeness check made when the file was picked (game-complete.ts). Only "incomplete" stops a copy.
   * Null when the file's kind is not checked, or it couldn't be read.
   */
  complete?: { verdict: 'complete' | 'incomplete' | 'looks-damaged' | 'cannot-tell'; reason: string } | null
  /**
   * The Safe Files answer (#362). `block` is a sentence for a file that must not be copied; `note` is a plain line.
   * `warned` is set when scanners warned: the person may then choose to copy this one file anyway (copyAnyway).
   */
  safety?: { block: string | null; note: string | null; warned?: { warnings: number; scanners: number } | null } | null
}

export interface PlanInput {
  files: IncomingFile[]
  /** Console folder chosen for each file type, such as { ".bin": "3do" }. */
  choices: Record<string, string>
  consoles?: ConsoleInfo[]
  /**
   * Files the person chose to copy anyway (#362), by item id. Only a file that is offered the choice counts: any other
   * id is reported in `invalidAnyway` and changes nothing.
   */
  anyway?: Set<number>
  /** Files that already exist on the card, as lower-case paths with "/" separators, such as "gba/mario.gba". */
  existing: Set<string>
  /** Names of the files in each console folder on the card, for the other-region check. Optional. */
  cardGames?: { folder: string; fileName: string }[]
  freeBytes: number
  fat: boolean
}

export type ItemStatus = 'ready' | 'needs-choice' | 'refused'

/**
 * File types that many files of other kinds share (notes, text). A single console using one of these is not enough to
 * say where a file goes, so the person is asked. Never filled in.
 */
export const GENERIC_TYPES: ReadonlySet<string> = new Set(['.txt'])

/**
 * Where a file's console came from. "your-choice": the person picked it for this file type. "one-console": only one
 * console uses this file type, so the app used it. "same-set": the console of the sheet the file belongs to. Null when
 * the file has no console yet.
 */
export type FolderFrom = 'your-choice' | 'one-console' | 'contents' | 'folder-name' | 'same-set' | null

export interface ImportItem {
  id: number
  name: string
  bytes: number
  status: ItemStatus
  /** Plain reason when refused, otherwise null. */
  reason: string | null
  /** Console folder, when known. */
  folder: string | null
  /** Where the console came from, or null when there is no console. */
  folderFrom: FolderFrom
  /** Card path inside the games partition, such as "gba/mario.gba". Null unless ready. */
  rel: string | null
  /** Name of the sheet this file belongs to, or null. */
  group: string | null
  /** A plain warning shown before the copy, such as "most likely the same game in another region". Null if none. */
  warning: string | null
  /** True when scanners warned and the person may choose to copy this one file anyway (#362). */
  copyAnyway: boolean
  /** True when the person chose to copy this file anyway, for this plan only. */
  chosen: boolean
}

export interface NeedChoice {
  ext: string
  options: { folder: string; name: string }[]
  /** How many files of this type are waiting. */
  files: number
}

/** A file type that already has a console (from the person's choice or from the one console it can use). */
export interface TypeChoice {
  ext: string
  /** The console the files of this type go to now. */
  folder: string
  from: 'your-choice' | 'one-console' | 'contents' | 'folder-name'
  options: { folder: string; name: string }[]
  /** How many files of this type are in the plan. */
  files: number
}

export interface ImportPlan {
  items: ImportItem[]
  needChoice: NeedChoice[]
  /** File types with a console already, so the person can see and change them. */
  typeChoices: TypeChoice[]
  readyCount: number
  readyBytes: number
  /** Bytes the copy needs, with the reserve kept back. */
  neededBytes: number
  freeBytes: number
  /** Plain reason the whole batch is blocked (such as no space), or null. */
  blocked: string | null
  /** Ids sent as "copy anyway" that were not offered it. They change nothing. */
  invalidAnyway: number[]
  /** Text that identifies this plan. The copy is refused if a new plan gives a different one. */
  signature: string
  notes: string[]
}

/** Every console that uses this file type, in folder order. */
export function consolesForExt(ext: string, consoles: ConsoleInfo[] = allConsoles()): ConsoleInfo[] {
  const lower = ext.toLowerCase()
  if (lower === '') return []
  return consoles.filter((c) => c.extensions.includes(lower))
}

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

/** CRC-32 of bytes read so far. Start with 0, and pass the result back in for the next piece. */
export function crc32Update(crc: number, bytes: Uint8Array): number {
  let c = (crc ^ 0xffffffff) >>> 0
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** The base name of a name from the computer or a sheet: the part after the last "/" or "\". */
function baseOf(name: string): string {
  const parts = name.split(/[\\/]/)
  return parts[parts.length - 1] ?? name
}

/**
 * File names a sheet points at. Only plain names count: a name with a folder part is refused by the caller.
 * .cue: FILE "x.bin" BINARY. .gdi: a track line whose fifth field is the file. .m3u: every line that isn't a comment.
 */
export function namesInSheet(ext: string, text: string): string[] {
  const out: string[] = []
  const lines = text.split(/\r?\n/)
  for (const line of lines) {
    if (ext === '.cue') {
      const m = /^\s*FILE\s+(?:"([^"]+)"|(\S+))\s+\S+/i.exec(line)
      if (m) out.push((m[1] ?? m[2])!)
    } else if (ext === '.gdi') {
      const m = /^\s*\d+\s+\d+\s+\d+\s+\d+\s+(?:"([^"]+)"|(\S+))\s+\d+/.exec(line)
      if (m) out.push((m[1] ?? m[2])!)
    } else if (ext === '.m3u') {
      const t = line.trim()
      if (t !== '' && !t.startsWith('#')) out.push(t)
    }
  }
  return out
}


/**
 * Works out where each file goes and whether it can be copied. Pure: the caller reads the computer and the card,
 * then passes what it found. Each step only ever refuses or waits; nothing is copied here.
 */
export function planImport(input: PlanInput): ImportPlan {
  const consoles = input.consoles ?? allConsoles()
  const notes: string[] = []
  const items: ImportItem[] = input.files.map((f, id) => ({
    id,
    name: f.name,
    bytes: f.bytes,
    status: 'ready',
    reason: null,
    folder: null,
    folderFrom: null,
    rel: null,
    group: null,
    warning: null,
    copyAnyway: false,
    chosen: false
  }))
  const anyway = input.anyway ?? new Set<number>()
  // Files held back only by a scanner's warning. They still hold their set together (see usable below).
  const safetyRefused = new Set<number>()
  const refuse = (item: ImportItem, reason: string) => {
    item.status = 'refused'
    item.reason = reason
    item.folder = null
    item.folderFrom = null
    item.rel = null
  }
  const baseAt = (i: number) => baseOf(input.files[i]!.name)
  const extAt = (i: number) => extname(baseAt(i)).toLowerCase()

  // Copy anyway (#362): only a file that scanners warned about, of a game kind, that has a console game folder to go to.
  // An archive whose folder can't be told apart stays blocked; a program never gets the choice.
  items.forEach((item, i) => {
    const file = input.files[i]!
    if (!file.safety?.warned || !file.safety.block) return
    const kind = kindOfName(baseAt(i))
    if (kind === 'program') return
    const folder = destinationFor(extAt(i), input.choices, consoles)
    item.copyAnyway = folder === null ? kind === 'game' : isGameFolder(folder)
    item.chosen = anyway.has(i) && item.copyAnyway
  })
  const invalidAnyway = [...anyway].filter((i) => !(items[i]?.copyAnyway)).sort((a, b) => a - b)

  // Step 1: each file on its own. Links, names, BIOS, and which console its type belongs to.
  items.forEach((item, i) => {
    const file = input.files[i]!
    const base = baseAt(i)
    if (file.link) return refuse(item, 'is a link. Links are never copied.')
    if (file.unreadable) return refuse(item, "could not be read, so it isn't copied.")
    if (file.safety?.block && !item.chosen) {
      safetyRefused.add(i)
      return refuse(item, file.safety.block)
    }
    if (file.name !== base) return refuse(item, 'is inside a folder. Pick the files themselves.')
    if (file.complete?.verdict === 'incomplete') return refuse(item, `is not whole, so it isn't copied. ${file.complete.reason}`)
    const problem = nameProblem(base)
    if (problem) return refuse(item, `The name ${problem}.`)
    const why = fileRefusal(base)
    if (why) return refuse(item, `This ${why}. Use the BIOS checker for BIOS files.`)
    const ext = extAt(i)
    const options = consolesForExt(ext, consoles)
    if (options.length === 0) return refuse(item, ext === '' ? 'has no file type, so no console can use it.' : `No console uses ${ext} files.`)
    const chosen = input.choices[ext]
    if (chosen !== undefined && options.some((o) => o.folder === chosen)) {
      item.folder = chosen
      item.folderFrom = 'your-choice'
    } else if (options.length === 1 && !GENERIC_TYPES.has(ext)) {
      item.folder = options[0]!.folder
      item.folderFrom = 'one-console'
    } else if (options.length > 1 && file.contentFolder && options.some((o) => o.folder === file.contentFolder)) {
      item.folder = file.contentFolder
      item.folderFrom = 'contents'
    } else if (options.length > 1 && file.folderHint && options.some((o) => o.folder === file.folderHint)) {
      item.folder = file.folderHint
      item.folderFrom = 'folder-name'
    } else {
      // Asked, not guessed: the reason says why the console is the person's choice.
      item.status = 'needs-choice'
      item.reason =
        options.length === 1
          ? `Only one console lists ${ext} files, but ${ext} is too common to guess. Choose the console.`
          : `${options.length} consoles use ${ext} files. Choose one.`
    }
  })

  // Step 2: sets. A playlist (.m3u) may list disc sheets (.cue, .gdi) and single files. A disc sheet lists only
  // single files. Two levels at most: a playlist, its discs, their tracks. A sheet that stands alone is a set too.
  // Each file belongs to one set. A file that two sets claim makes every one of them refused.
  const keyOf = (i: number) => baseAt(i).toLowerCase()
  const ext = (i: number) => extAt(i)
  const isPlaylist = (i: number) => ext(i) === '.m3u'
  const isDisc = (i: number) => ext(i) === '.cue' || ext(i) === '.gdi'
  const owner = new Map<number, string>()
  const failed = new Map<string, string>()
  // The first problem for a set is the one reported. Every member is still claimed, so all of it is refused together.
  const fail = (set: string, reason: string) => {
    if (!failed.has(set)) failed.set(set, reason)
  }
  const clash = new Set<string>()
  const claim = (j: number, key: string) => {
    const cur = owner.get(j)
    if (cur === undefined) owner.set(j, key)
    else if (cur !== key) {
      clash.add(cur)
      clash.add(key)
    }
  }
  // A file held back by a warning still counts for its set, so the set goes out together or not at all.
  const usable = (i: number) =>
    items[i]!.status !== 'refused' || (safetyRefused.has(i) && items[i]!.reason === input.files[i]!.safety?.block)
  // Resolves the names a sheet points at. Records the first problem for the set and returns null.
  const resolve = (set: string, from: number, raw: string): number | null => {
    if (raw.includes('/') || raw.includes('\\') || raw === '..' || raw === '.') {
      fail(set, `points at "${raw}", which is outside its own folder.`)
      return null
    }
    const want = raw.toLowerCase()
    const j = input.files.findIndex((f, k) => k !== from && baseOf(f.name).toLowerCase() === want && usable(k))
    if (j < 0) {
      fail(set, `needs ${raw}, which is not in the selection. Choose it too.`)
      return null
    }
    return j
  }
  const playlists = items.map((_, i) => i).filter((i) => isPlaylist(i) && usable(i))
  for (const i of playlists) {
    const key = keyOf(i)
    const text = input.files[i]!.text
    if (text === null) {
      fail(key, 'is a game sheet that could not be read, or is too big to check.')
      continue
    }
    owner.set(i, key)
    for (const raw of namesInSheet('.m3u', text)) {
      const j = resolve(key, i, raw)
      if (j === null) continue
      if (j === i || isPlaylist(j)) {
        fail(key, `lists ${raw}, which is a playlist. Playlists can't list playlists.`)
        break
      }
      if (isDisc(j)) {
        const discText = input.files[j]!.text
        if (discText === null) {
          fail(key, `needs ${raw}, which could not be read, or is too big to check.`)
          continue
        }
        claim(j, key)
        for (const track of namesInSheet(ext(j), discText)) {
              const k = resolve(key, j, track)
          if (k === null) continue
          if (k === i || k === j || isPlaylist(k) || isDisc(k)) {
            fail(key, `${raw} lists ${track}, which is a sheet or a loop. Two levels at most.`)
            break
          }
          claim(k, key)
        }
      } else {
        claim(j, key)
      }
    }
  }
  for (const i of items.map((_, n) => n)) {
    if (!isDisc(i) || !usable(i) || owner.has(i)) continue
    const key = keyOf(i)
    const text = input.files[i]!.text
    if (text === null) {
      fail(key, 'is a game sheet that could not be read, or is too big to check.')
      continue
    }
    claim(i, key)
    for (const track of namesInSheet(ext(i), text)) {
      const k = resolve(key, i, track)
      if (k === null) continue
      if (k === i || isPlaylist(k) || isDisc(k)) {
        fail(key, `lists ${track}, which is a sheet or a loop. Two levels at most.`)
        break
      }
      claim(k, key)
    }
  }
  for (const [j, key] of owner) items[j]!.group = key
  for (const key of new Set([...clash, ...failed.keys()])) {
    const reason = clash.has(key)
      ? "is listed by more than one game sheet, so the sets can't be copied."
      : failed.get(key)!
    for (const item of items) {
      if (item.group === key && item.status !== 'refused') refuse(item, reason)
    }
    const own = items.findIndex((_, n) => keyOf(n) === key && (isPlaylist(n) || isDisc(n)))
    if (own >= 0 && items[own]!.status !== 'refused') refuse(items[own]!, reason)
  }
  for (const key of clash) {
    for (const item of items) if (item.group === key) refuse(item, "is listed by more than one game sheet, so the sets can't be copied.")
  }

  // Step 3: the set's console. The top sheet's choice (asked once) is used for every file in the set.
  const topByKey = new Map<string, ImportItem>()
  items.forEach((item, i) => {
    if (item.group !== null && keyOf(i) === item.group) topByKey.set(item.group, item)
  })
  items.forEach((item) => {
    if (item.group === null || item.status === 'refused') return
    const top = topByKey.get(item.group)
    if (!top || top.status === 'refused') return
    if (top.folder === null) {
      if (item !== top) {
        item.status = 'needs-choice'
        item.reason = `waits for ${top.name}, which needs a console chosen.`
      }
      return
    }
    item.folder = top.folder
    if (item !== top) {
      item.status = 'ready'
      item.reason = null
      item.folderFrom = 'same-set'
    }
  })

  const onCard = regionIndex(input.cardGames ?? [])
  // Step 4: the card. A name already there, a duplicate in this batch, FAT's size limit, and the same game
  // from another region (a warning only: the copy still goes ahead).
  const seenRel = new Set<string>()
  items.forEach((item) => {
    if (item.status !== 'ready' || item.folder === null) return
    const rel = `${item.folder}/${item.name}`
    const key = rel.toLowerCase()
    if (input.fat && item.bytes >= FAT_MAX_FILE) return refuse(item, "is 4 GB or more, and FAT32 can't hold a file that big.")
    if (input.existing.has(key)) {
      return refuse(item, 'a file with this name is already on the card, so it will be skipped. Nothing is replaced.')
    }
    if (seenRel.has(key)) return refuse(item, 'is picked twice, under the same name.')
    seenRel.add(key)
    item.rel = rel
    const safetyNote = input.files[item.id]?.safety?.note ?? null
    const warned = input.files[item.id]?.safety?.warned
    const anywayNote = item.chosen && warned ? anywayLine(warned) : null
    item.warning = [anywayNote, safetyNote, otherRegionWarning(item.name, item.folder, onCard)].filter(Boolean).join(' ') || null
  })

  // Step 5: a set goes together or not at all.
  const groups = new Set(items.map((i) => i.group).filter((g): g is string => g !== null))
  for (const key of groups) {
    const set = items.filter((i) => i.group === key)
    const broken = set.find((i) => i.status === 'refused')
    if (broken) {
      for (const i of set) if (i.status !== 'refused') refuse(i, `goes with ${broken.name}, which can't be copied.`)
    }
  }

  // The choices still needed: one per file type, for files not in a set (and for a sheet itself).
  const needMap = new Map<string, NeedChoice>()
  items.forEach((item, i) => {
    if (item.status !== 'needs-choice') return
    if (item.group !== null && item.group !== keyOf(i)) return
    const ext = extAt(i)
    const options = consolesForExt(ext, consoles)
    const entry = needMap.get(ext) ?? { ext, options: options.map((o) => ({ folder: o.folder, name: o.name })), files: 0 }
    entry.files++
    needMap.set(ext, entry)
  })

  const typeMap = new Map<string, TypeChoice>()
  items.forEach((item, i) => {
    if (item.folder === null || item.folderFrom === null || item.folderFrom === 'same-set') return
    if (item.status === 'refused') return
    const ext = extAt(i)
    const entry = typeMap.get(ext)
    if (entry) {
      entry.files++
      if (item.folderFrom === 'your-choice') entry.from = 'your-choice'
    } else {
      typeMap.set(ext, {
        ext,
        folder: item.folder,
        from: item.folderFrom,
        options: consolesForExt(ext, consoles).map((o) => ({ folder: o.folder, name: o.name })),
        files: 1
      })
    }
  })

  const readyItems = items.filter((i) => i.status === 'ready' && i.rel !== null)
  const readyBytes = readyItems.reduce((sum, i) => sum + i.bytes, 0)
  const neededBytes = readyBytes + FULL_CARD_BYTES
  let blocked: string | null = null
  if (readyItems.length > 0 && neededBytes > input.freeBytes) {
    blocked = `There is not enough space on the card. The copy needs ${megabytes(neededBytes)} MB, including 64 MB kept free, and the card has ${megabytes(input.freeBytes)} MB.`
  }
  const signature = JSON.stringify(items.map((i) => [i.name, i.bytes, i.status, i.rel, i.warning]))
  if (readyItems.length === 0 && items.length > 0) notes.push('Nothing can be copied yet.')
  return {
    items,
    needChoice: [...needMap.values()],
    typeChoices: [...typeMap.values()],
    readyCount: readyItems.length,
    readyBytes,
    neededBytes,
    freeBytes: input.freeBytes,
    blocked,
    invalidAnyway,
    signature,
    notes
  }
}

/** The console folder a file type goes to with these choices, or null when the person still has to choose. */
function destinationFor(ext: string, choices: Record<string, string>, consoles: ConsoleInfo[]): string | null {
  const options = consolesForExt(ext, consoles)
  const chosen = choices[ext]
  if (chosen !== undefined && options.some((o) => o.folder === chosen)) return chosen
  if (options.length === 1 && !GENERIC_TYPES.has(ext)) return options[0]!.folder
  return null
}

/** A console's game folder: never the ports folder, never a folder we don't know. */
function isGameFolder(folder: string): boolean {
  return folder.toLowerCase() !== 'ports' && consoleInfo(folder) !== undefined
}

/** The line a file keeps when it was copied anyway. Counts come from the scanners' answer. */
export function anywayLine(warned: { warnings: number; scanners: number }): string {
  return `Copied although ${warned.warnings} of ${warned.scanners} scanners warned.`
}

/**
 * The plain reason shown next to a console, or null when there is none to show. Never says more than the plan knows.
 * `consoleLabel` is the console's name, such as "GBA".
 */
export function folderReason(from: FolderFrom, ext: string, consoleLabel: string): string | null {
  if (from === 'your-choice') return `You chose ${consoleLabel} for ${ext} files.`
  if (from === 'one-console') return `Only ${consoleLabel} uses ${ext} files.`
  if (from === 'same-set') return 'It goes with the game sheet it belongs to.'
  if (from === 'folder-name') return `It was in a folder named for ${consoleLabel}.`
  if (from === 'contents') return `What is inside it is a ${consoleLabel} game.`
  return null
}

/**
 * A warning when the card already has this game from another region. Uses the same title and region reading as the
 * duplicate finder, and only when both names give a region and the other tags match. Arcade and ports are skipped,
 * as the duplicate finder skips them. Most likely only: the names are all we have.
 */
export function otherRegionWarning(name: string, folder: string, index: Map<string, RegionGame[]>): string | null {
  if (!regionsMatter(folder)) return null
  const mine = describeName(name, folder)
  if (mine.region === null) return null
  const same = index.get(regionKey(folder, mine.titleKey, mine.differences)) ?? []
  const other = same.find((g) => g.region !== mine.region && g.fileName.toLowerCase() !== name.toLowerCase())
  if (!other) return null
  return `This is most likely the same game in another region. ${other.fileName} is already on the card. It will still be copied.`
}

export interface RegionGame {
  fileName: string
  region: string
}

/** The card's games by title, each name read once: a big import onto a full card would otherwise take minutes. */
export function regionIndex(games: { folder: string; fileName: string }[]): Map<string, RegionGame[]> {
  const index = new Map<string, RegionGame[]>()
  for (const { folder, fileName } of games) {
    if (!regionsMatter(folder)) continue
    const { region, titleKey, differences } = describeName(fileName, folder)
    if (region === null) continue
    const key = regionKey(folder, titleKey, differences)
    const list = index.get(key)
    if (list) list.push({ fileName, region })
    else index.set(key, [{ fileName, region }])
  }
  return index
}

function regionsMatter(folder: string): boolean {
  return !consoleInfo(folder)?.arcade && folder.toLowerCase() !== 'ports'
}

function regionKey(folder: string, titleKey: string, differences: readonly string[]): string {
  return JSON.stringify([folder, titleKey, differences])
}

/**
 * True when a planned file counts as one game: a file on its own, or the sheet (.cue, .gdi, .m3u) of a set. The tracks
 * of a set (its .bin files) go with the sheet and are not counted again.
 */
export function countsAsGame(item: { group: string | null; name: string }): boolean {
  return item.group === null || /\.(cue|gdi|m3u)$/i.test(item.name)
}

export function megabytes(bytes: number): number {
  return Math.ceil(bytes / 1e6)
}
