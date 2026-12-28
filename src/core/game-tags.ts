import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { LedgerAction, LedgerItem } from './ledger'
import { listGamesIn } from './listing'
import { checkDrive } from './safety'
import { gamesPartitions, withGamesPartition } from './scan'
import type { Drive, Game } from './types'

/*
 * Game tags: the person's own labels for games ("Co-op", "Beaten", "Kids"). One file on the games partition:
 *
 *   <games partition>/rk3326-studio/tags.json      written only by this app
 *   <games partition>/.rk3326-studio/tags-previous.json   the version before the last save
 *
 * Game ids are paths from the games partition with "/" separators ("snes/Game.sfc"). Nothing here takes a
 * computer path. The file is untrusted: anything that doesn't match the format is reported, and a damaged
 * file is never overwritten. Writes use the same approach as handheld.ts: a temporary file, a sync, a read
 * back, a check that the file is still the one that was read, then a rename.
 */

export const TAG_FORMAT = 1
export const COLOURS = ['red', 'orange', 'green', 'teal', 'blue', 'purple', 'pink', 'grey'] as const
export type Colour = (typeof COLOURS)[number]
export const MAX_TAGS = 200
export const MAX_GAMES = 20_000
export const MAX_NAME = 40
export const MAX_PATH = 300
export const MAX_TAG_BYTES = 2 * 1024 * 1024
/** Bigger files are not read at all. They are reported as too big. */
const MAX_READ_BYTES = 16 * 1024 * 1024
const FOLDER = 'rk3326-studio'
const FILE = 'tags.json'
const BACKUP_FOLDER = '.rk3326-studio'
const PREVIOUS = 'tags-previous.json'
const MAX_MATCHES = 5
/** Matches are worked out for this many missing games at a time. The rest get theirs as these are dealt with. */
const MAX_MISSING_MATCHED = 200
const MAX_LEDGER_ITEMS = 200
export const MAX_RULES = 50
export const MAX_RULE_VALUE = 100

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/
const PATH_BAD = /[\u0000-\u001f\u007f-\u009f\\:]/
const ID_SHAPE = /^[a-z0-9-]{1,32}$/

export interface TagRecord {
  id: string
  name: string
  color: Colour
  /** Fields this version doesn't know. Kept as they were. */
  extra: Record<string, unknown>
}

export interface GameTagRecord {
  path: string
  tags: string[]
  /** Tags on this game that a rule put there. Only ever a subset of `tags`. */
  fromRule: string[]
  /** Tags the owner took off this game by hand. A rule never puts these back. */
  off: string[]
  extra: Record<string, unknown>
}

export const RULE_FIELDS = ['console', 'genre', 'region', 'players', 'year'] as const
export type RuleField = (typeof RULE_FIELDS)[number]

/** A saved rule: "games where <field> is <value> get <tag>". Stored in the same file, under "rules". */
export interface RuleRecord {
  id: string
  tagId: string
  field: RuleField
  value: string
  extra: Record<string, unknown>
}

export interface TagStore {
  tags: TagRecord[]
  games: GameTagRecord[]
  rules: RuleRecord[]
  extra: Record<string, unknown>
}

export interface Ledger {
  action: LedgerAction
  title: string
  items: LedgerItem[]
}

export type MutationResult = { ok: true; ledger: Ledger } | { ok: false; reason: string }
export type Mutation = (store: TagStore, games: Map<string, Game>) => MutationResult

export type EditResult =
  | { status: 'done'; ledger: Ledger }
  | { status: 'refused'; reason: string }
  /** The file changed since the screen read it. Nothing was written. */
  | { status: 'changed' }

export interface TagView {
  id: string
  name: string
  color: Colour
  /** Games that carry the tag, including any whose file is missing. */
  count: number
}

export interface GameView {
  id: string
  title: string
  fileName: string
  console: string
  consoleFolder: string
  tags: string[]
}

export interface MissingView {
  id: string
  fileName: string
  candidates: { id: string; title: string; console: string }[]
}

export type FileState = 'absent' | 'ok' | 'damaged' | 'newer' | 'unsafe'

export interface RuleView {
  id: string
  tagId: string
  tagName: string
  field: RuleField
  value: string
}

export interface TagScreen {
  /** False when the card can't be used for tags. `reason` says why. */
  ready: boolean
  reason: string | null
  file: FileState
  fileReason: string | null
  /** Identifies the file as it was read. Sent back with each change so a changed file is refused. */
  version: string | null
  tags: TagView[]
  games: GameView[]
  missing: MissingView[]
  consoles: { folder: string; name: string }[]
  rules: RuleView[]
  canUndo: boolean
  notes: string[]
}

/* ---- Checking the data ---- */

class TagRefusal extends Error {}
class Damaged extends Error {}

function refuse(reason: string): never {
  throw new TagRefusal(reason)
}

function damage(reason: string): never {
  throw new Damaged(reason)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function rest(source: Record<string, unknown>, known: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(source)) if (!known.includes(key)) out[key] = source[key]
  return out
}

/** A tag name as it should be written: trimmed, one line, at most 40 characters. Null when it can't be used. */
export function cleanName(text: unknown): string | null {
  if (typeof text !== 'string') return null
  const name = text.normalize('NFC').trim().replace(/\s+/g, ' ')
  if (name.length === 0 || [...name].length > MAX_NAME || CONTROL.test(name)) return null
  return name
}

/** A game path from the games partition. Null when it isn't a plain relative path. */
export function cleanPath(text: unknown): string | null {
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_PATH) return null
  if (PATH_BAD.test(text)) return null
  if (text.split('/').some((part) => part === '' || part === '.' || part === '..')) return null
  return text
}

export function emptyStore(): TagStore {
  return { tags: [], games: [], rules: [], extra: {} }
}

/** A game entry is written only when it still says something: a tag, or a tag taken off by hand. */
function isKept(game: GameTagRecord): boolean {
  return game.tags.length > 0 || game.off.length > 0
}

/** Drops empty game entries, keeps "from a rule" only for tags still on the game, and checks nothing else. */
function tidy(store: TagStore): void {
  for (const game of store.games) {
    game.fromRule = game.fromRule.filter((id) => game.tags.includes(id))
    game.off = game.off.filter((id) => !game.tags.includes(id))
  }
  store.games = store.games.filter(isKept)
}

/** Only the tag records and game links that the file holds. Empty games are not written. */
function serialise(store: TagStore): Buffer {
  const out = {
    format: TAG_FORMAT,
    tags: store.tags.map((tag) => ({ id: tag.id, name: tag.name, color: tag.color, ...tag.extra })),
    games: store.games.filter(isKept).map((game) => ({
      path: game.path,
      tags: game.tags,
      ...(game.fromRule.length > 0 ? { fromRule: game.fromRule } : {}),
      ...(game.off.length > 0 ? { off: game.off } : {}),
      ...game.extra
    })),
    ...(store.rules.length > 0
      ? { rules: store.rules.map((rule) => ({ id: rule.id, tagId: rule.tagId, field: rule.field, value: rule.value, ...rule.extra })) }
      : {}),
    ...store.extra
  }
  return Buffer.from(`${JSON.stringify(out, null, 2)}\n`, 'utf8')
}

export type Parsed =
  | { kind: 'ok'; store: TagStore; notes: string[] }
  | { kind: 'newer' }
  | { kind: 'damaged'; reason: string }

/** Reads the file's bytes. Anything that doesn't match the format is "damaged", with the first thing wrong. */
export function parseTagFile(bytes: Buffer): Parsed {
  if (bytes.length > MAX_TAG_BYTES) return { kind: 'damaged', reason: 'It is bigger than 2 MB.' }
  try {
    let json: unknown
    try {
      json = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''))
    } catch {
      damage('It is not valid JSON.')
    }
    if (!isObject(json)) damage('It does not hold a list of tags.')
    if (typeof json.format === 'number' && Number.isInteger(json.format) && json.format > TAG_FORMAT) return { kind: 'newer' }
    if (json.format !== TAG_FORMAT) damage('Its format number is missing or not known.')

    const notes: string[] = []
    if (!Array.isArray(json.tags) || json.tags.length > MAX_TAGS) damage(`It must hold a list of up to ${MAX_TAGS} tags.`)
    const tags: TagRecord[] = []
    for (const raw of json.tags) {
      if (!isObject(raw)) damage('A tag is not written as a record.')
      if (typeof raw.id !== 'string' || !ID_SHAPE.test(raw.id)) damage('A tag has an id that is not allowed.')
      const name = cleanName(raw.name)
      if (name === null || name !== raw.name) damage('A tag has a name that is not allowed.')
      if (!COLOURS.includes(raw.color as Colour)) damage('A tag has a colour this version does not know.')
      tags.push({ id: raw.id, name, color: raw.color as Colour, extra: rest(raw, ['id', 'name', 'color']) })
    }
    if (new Set(tags.map((t) => t.id)).size !== tags.length) damage('Two tags have the same id.')
    if (new Set(tags.map((t) => t.name.toLocaleLowerCase())).size !== tags.length) damage('Two tags have the same name.')

    if (!Array.isArray(json.games) || json.games.length > MAX_GAMES) damage(`It must hold a list of up to ${MAX_GAMES} games.`)
    const known = new Set(tags.map((t) => t.id))
    const games = new Map<string, GameTagRecord>()
    let unknownLinks = 0
    let merged = 0
    const knownIds = (list: unknown, what: string): string[] => {
      if (list === undefined) return []
      if (!Array.isArray(list) || list.some((id) => typeof id !== 'string')) damage(`A game has ${what} that are not a list.`)
      return (list as string[]).filter((id) => {
        if (known.has(id)) return true
        unknownLinks++
        return false
      })
    }
    for (const raw of json.games) {
      if (!isObject(raw)) damage('A game is not written as a record.')
      const path = cleanPath(raw.path)
      if (path === null) damage('A game has a path that is not allowed.')
      if (!Array.isArray(raw.tags) || raw.tags.some((id) => typeof id !== 'string')) damage('A game has tags that are not a list.')
      const ids = knownIds(raw.tags, 'tags')
      const fromRule = knownIds(raw.fromRule, 'rule tags')
      const off = knownIds(raw.off, 'tags taken off by hand')
      const existing = games.get(path)
      if (existing) {
        merged++
        existing.tags = [...new Set([...existing.tags, ...ids])]
        existing.fromRule = [...new Set([...existing.fromRule, ...fromRule])]
        existing.off = [...new Set([...existing.off, ...off])]
      } else {
        games.set(path, {
          path,
          tags: [...new Set(ids)],
          fromRule: [...new Set(fromRule)],
          off: [...new Set(off)],
          extra: rest(raw, ['path', 'tags', 'fromRule', 'off'])
        })
      }
    }
    const rules: RuleRecord[] = []
    let droppedRules = 0
    if (json.rules !== undefined) {
      if (!Array.isArray(json.rules) || json.rules.length > MAX_RULES) damage(`It must hold a list of up to ${MAX_RULES} rules.`)
      for (const raw of json.rules) {
        if (!isObject(raw)) damage('A rule is not written as a record.')
        if (typeof raw.id !== 'string' || !ID_SHAPE.test(raw.id)) damage('A rule has an id that is not allowed.')
        if (!RULE_FIELDS.includes(raw.field as RuleField)) damage('A rule uses a field this version does not know.')
        if (typeof raw.value !== 'string' || raw.value.length === 0 || raw.value.length > MAX_RULE_VALUE || CONTROL.test(raw.value)) {
          damage('A rule has a value that is not allowed.')
        }
        if (typeof raw.tagId !== 'string') damage('A rule has a tag that is not allowed.')
        if (!known.has(raw.tagId)) {
          droppedRules++
          continue
        }
        rules.push({
          id: raw.id,
          tagId: raw.tagId,
          field: raw.field as RuleField,
          value: raw.value,
          extra: rest(raw, ['id', 'tagId', 'field', 'value'])
        })
      }
    }
    if (unknownLinks > 0) notes.push(`${unknownLinks} tag link${unknownLinks === 1 ? '' : 's'} point to a tag not in the file. They are dropped on the next save.`)
    if (merged > 0) notes.push(`${merged} game entr${merged === 1 ? 'y is' : 'ies are'} listed twice. They are joined on the next save.`)
    if (droppedRules > 0) notes.push(`${droppedRules} rule${droppedRules === 1 ? ' uses a tag' : 's use tags'} not in the file. ${droppedRules === 1 ? 'It is' : 'They are'} dropped on the next save.`)
    return {
      kind: 'ok',
      store: { tags, games: [...games.values()], rules, extra: rest(json, ['format', 'tags', 'games', 'rules']) },
      notes
    }
  } catch (error) {
    if (error instanceof Damaged) return { kind: 'damaged', reason: error.message }
    throw error
  }
}

/* ---- The card ---- */

type Card = { ok: true; root: string } | { ok: false; reason: string }

/** The one games partition of the card, or the plain reason it can't be used. Same rule as handheld.ts. */
async function cardFor(drive: Drive): Promise<Card> {
  const safety = checkDrive(drive)
  if (!safety.ok) return { ok: false, reason: safety.reason }
  const partitions = gamesPartitions(await withGamesPartition(drive))
  if (partitions.length === 0) return { ok: false, reason: 'No games partition (EASYROMS) was found on this card.' }
  if (partitions.length > 1) return { ok: false, reason: 'This card has more than one games partition, so tags cannot choose one.' }
  const root = partitions[0]!.mountPath
  if (!root) return { ok: false, reason: 'The games partition is not mounted.' }
  return { ok: true, root }
}

async function rootOf(drive: Drive): Promise<string> {
  const card = await cardFor(drive)
  if (!card.ok) refuse(card.reason)
  return card.root
}

type Kind = 'missing' | 'folder' | 'file' | 'link' | 'other'

async function kindOf(path: string): Promise<Kind> {
  try {
    const info = await lstat(path)
    if (info.isSymbolicLink()) return 'link'
    if (info.isDirectory()) return 'folder'
    if (info.isFile()) return 'file'
    return 'other'
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing'
    throw error
  }
}

const NOT_PLAIN = 'Something other than a plain file is in the way. Nothing was changed.'

/** Makes sure a folder exists and is a real folder. Refuses links and anything else. */
async function ensureFolder(path: string): Promise<void> {
  const kind = await kindOf(path)
  if (kind === 'missing') {
    await mkdir(path)
    return
  }
  if (kind !== 'folder') refuse(NOT_PLAIN)
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * What identifies a file as it is now. For a normal file, its hash. For a file too big to read, its size and
 * change time, which is enough to notice that it changed.
 */
async function versionOf(path: string): Promise<string | null> {
  const kind = await kindOf(path)
  if (kind === 'missing') return null
  if (kind !== 'file') refuse(NOT_PLAIN)
  const info = await lstat(path)
  if (info.size > MAX_READ_BYTES) return `stat:${info.size}:${info.mtimeMs}`
  return sha256(await readFile(path))
}

type Current =
  | { kind: 'absent'; version: null }
  | { kind: 'ok'; version: string; bytes: Buffer; store: TagStore; notes: string[] }
  | { kind: 'damaged'; version: string; reason: string; bytes: Buffer | null }
  | { kind: 'newer'; version: string; bytes: Buffer }

/** Reads tags.json as it is now. Never writes. Refuses anything that is not a plain file. */
async function readCurrent(root: string): Promise<Current> {
  const path = join(root, FOLDER, FILE)
  const kind = await kindOf(path)
  if (kind === 'missing') return { kind: 'absent', version: null }
  if (kind !== 'file') refuse(NOT_PLAIN)
  const info = await lstat(path)
  if (info.size > MAX_READ_BYTES) {
    return { kind: 'damaged', version: `stat:${info.size}:${info.mtimeMs}`, reason: 'It is bigger than 2 MB.', bytes: null }
  }
  const bytes = await readFile(path)
  const version = sha256(bytes)
  const parsed = parseTagFile(bytes)
  if (parsed.kind === 'newer') return { kind: 'newer', version, bytes }
  if (parsed.kind === 'damaged') return { kind: 'damaged', version, reason: parsed.reason, bytes }
  return { kind: 'ok', version, bytes, store: parsed.store, notes: parsed.notes }
}

/** The version before the last save, if it is a good file. Null when there isn't one. */
async function readPrevious(root: string): Promise<{ bytes: Buffer; store: TagStore } | null> {
  const path = join(root, BACKUP_FOLDER, PREVIOUS)
  if ((await kindOf(path)) !== 'file') return null
  const info = await lstat(path)
  if (info.size > MAX_TAG_BYTES) return null
  const bytes = await readFile(path)
  const parsed = parseTagFile(bytes)
  return parsed.kind === 'ok' ? { bytes, store: parsed.store } : null
}

/**
 * Writes `bytes` as dir/name. Replaces only a plain file. Writes a temporary file, syncs it, reads it back, checks
 * the target still holds `expected` (when given), then renames it over the old file.
 */
async function writeFileSafely(dir: string, name: string, bytes: Buffer, expected?: string | null): Promise<void> {
  const target = join(dir, name)
  const kind = await kindOf(target)
  if (kind !== 'missing' && kind !== 'file') refuse(NOT_PLAIN)
  const temp = join(dir, `.rk3326-${randomBytes(6).toString('hex')}.tmp`)
  try {
    const handle = await open(temp, 'wx')
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
    if (!(await readFile(temp)).equals(bytes)) refuse('The copy did not read back the same. Nothing was changed.')
    if (expected !== undefined && (await versionOf(target)) !== expected) {
      refuse('The tag file changed while it was being saved. Nothing was changed.')
    }
    await rename(temp, target)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
  if (!(await readFile(target)).equals(bytes)) refuse('The saved file did not read back the same.')
}

/** Saves `bytes` as the tag file. The version being replaced is kept as the previous version first. */
async function commit(root: string, bytes: Buffer, current: Current): Promise<void> {
  const studio = join(root, FOLDER)
  const backup = join(root, BACKUP_FOLDER)
  await ensureFolder(studio)
  await ensureFolder(backup)
  if (current.kind === 'ok') {
    await writeFileSafely(backup, PREVIOUS, current.bytes)
  } else if (current.kind === 'absent' && (await kindOf(join(backup, PREVIOUS))) === 'missing') {
    // So the first save can be undone: the earlier state was an empty list.
    await writeFileSafely(backup, PREVIOUS, serialise(emptyStore()))
  }
  await writeFileSafely(studio, FILE, bytes, current.version)
}

/* ---- Reading the screen ---- */

function emptyScreen(reason: string | null, file: FileState = 'absent', fileReason: string | null = null): TagScreen {
  return {
    ready: false,
    reason,
    file,
    fileReason,
    version: null,
    tags: [],
    games: [],
    missing: [],
    consoles: [],
    rules: [],
    canUndo: false,
    notes: []
  }
}

/** Lower case, no accents, letters and numbers only. Used to guess a missing game's new name. */
export function matchKey(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

export interface Keyed {
  game: Game
  title: string
  file: string
}

/** Each game's name in matchable form, worked out once for the whole list. */
export function keyed(games: Game[]): Keyed[] {
  return games.map((game) => ({
    game,
    title: matchKey(game.title),
    file: matchKey(game.fileName.replace(/\.[^.]*$/, ''))
  }))
}

/** Likely new homes for a missing game: same name first, then names that contain each other. Best first. */
export function candidatesFor(path: string, index: Keyed[]): MissingView['candidates'] {
  const fileName = path.split('/').pop() ?? path
  const stem = matchKey(fileName.replace(/\.[^.]*$/, ''))
  if (stem.length === 0) return []
  const scored: { score: number; game: Game }[] = []
  for (const { game, title, file } of index) {
    let score = 0
    if (file === stem || title === stem) score = 3
    else if (stem.length >= 4 && (file.includes(stem) || (file.length >= 4 && stem.includes(file)) || title.includes(stem))) score = 1
    if (score > 0) scored.push({ score, game })
  }
  scored.sort((a, b) => b.score - a.score || a.game.id.localeCompare(b.game.id))
  return scored.slice(0, MAX_MATCHES).map(({ game }) => ({ id: game.id, title: game.title, console: game.consoleName }))
}

function fileReasonOf(current: Current): string | null {
  if (current.kind === 'newer') return 'This file was made by a newer version of this app. It is left alone.'
  if (current.kind === 'damaged') return current.reason
  return null
}

/** Everything the screen needs. Only reads. */
export async function readTagScreen(drive: Drive): Promise<TagScreen> {
  const card = await cardFor(drive)
  if (!card.ok) return emptyScreen(card.reason)
  let games: Game[]
  try {
    games = (await listGamesIn(card.root, { titles: true })).games
  } catch {
    return emptyScreen("The games partition couldn't be read.")
  }
  let current: Current
  try {
    current = await readCurrent(card.root)
  } catch (error) {
    if (error instanceof TagRefusal) return { ...emptyScreen(null, 'unsafe', error.message), games: [] }
    throw error
  }
  const usable = current.kind === 'ok' || current.kind === 'absent'
  const store = current.kind === 'ok' ? current.store : emptyStore()
  const present = new Map(games.map((game) => [game.id, game]))
  const linked = new Map(store.games.map((entry) => [entry.path, entry]))
  const counts = new Map<string, number>()
  for (const entry of store.games) for (const id of entry.tags) counts.set(id, (counts.get(id) ?? 0) + 1)
  const file: FileState = current.kind === 'absent' ? 'absent' : current.kind
  const previous = usable && current.kind === 'ok' ? await readPrevious(card.root) : null
  const missingPaths = usable ? store.games.filter((entry) => !present.has(entry.path)) : []
  const index = missingPaths.length > 0 ? keyed(games) : []
  const consoles = new Map<string, string>()
  for (const game of games) consoles.set(game.consoleFolder, game.consoleName)

  return {
    ready: true,
    reason: null,
    file,
    fileReason: fileReasonOf(current),
    version: current.kind === 'absent' ? null : current.version,
    tags: store.tags.map((tag) => ({ id: tag.id, name: tag.name, color: tag.color, count: counts.get(tag.id) ?? 0 })),
    games: games.map((game) => ({
      id: game.id,
      title: game.title,
      fileName: game.fileName,
      console: game.consoleName,
      consoleFolder: game.consoleFolder,
      tags: linked.get(game.id)?.tags ?? []
    })),
    missing: missingPaths.map((entry, i) => ({
      id: entry.path,
      fileName: entry.path.split('/').pop() ?? entry.path,
      candidates: i < MAX_MISSING_MATCHED ? candidatesFor(entry.path, index) : []
    })),
    consoles: [...consoles].map(([folder, name]) => ({ folder, name })).sort((a, b) => a.name.localeCompare(b.name)),
    rules: store.rules.map((rule) => ({
      id: rule.id,
      tagId: rule.tagId,
      tagName: findTag(store, rule.tagId)?.name ?? rule.tagId,
      field: rule.field,
      value: rule.value
    })),
    canUndo:
      previous !== null && (current.kind === 'absent' || (current.kind === 'ok' && !previous.bytes.equals(current.bytes))),
    notes: current.kind === 'ok' ? current.notes : []
  }
}

/* ---- Changing the file ---- */

async function guarded(run: () => Promise<EditResult>): Promise<EditResult> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof TagRefusal) return { status: 'refused', reason: error.message }
    throw error
  }
}

/** The one list of games on the card, for checks before a change. Titles aren't needed. */
async function gameMap(root: string): Promise<Map<string, Game>> {
  return new Map((await listGamesIn(root, { titles: false })).games.map((game) => [game.id, game]))
}

/**
 * Applies one change to the tag file. `version` is what the screen last read. The change runs on a fresh read, so
 * a file that changed since is refused. Writes nothing when `mutation` refuses or nothing would change.
 * Call it inside context.change, so nothing else can change the card at the same time.
 */
export async function editTags(drive: Drive, version: string | null, mutation: Mutation): Promise<EditResult> {
  return guarded(async () => {
    const root = await rootOf(drive)
    const current = await readCurrent(root)
    if (current.kind === 'newer') refuse('This file was made by a newer version of this app. It is left alone.')
    if (current.kind === 'damaged') refuse(`The tag file is damaged: ${current.reason} It is not changed. Set it aside to start again.`)
    if (current.version !== version) return { status: 'changed' }
    const store: TagStore = current.kind === 'ok' ? structuredClone(current.store) : emptyStore()
    const games = await gameMap(root)
    const result = mutation(store, games)
    if (!result.ok) refuse(result.reason)
    tidy(store)
    if (store.tags.length > MAX_TAGS) refuse(`There can be at most ${MAX_TAGS} tags.`)
    if (store.games.length > MAX_GAMES) refuse(`There can be at most ${MAX_GAMES.toLocaleString()} tagged games.`)
    const bytes = serialise(store)
    if (bytes.length > MAX_TAG_BYTES) refuse('The tag file would be bigger than 2 MB. Nothing was changed.')
    if (current.kind === 'ok' && bytes.equals(current.bytes)) refuse('Nothing would change.')
    await commit(root, bytes, current)
    return { status: 'done', ledger: result.ledger }
  })
}

/**
 * Runs a change on a fresh read and returns what it would do. Writes nothing and takes no busy flag, so it can be
 * used to show a preview. The same mutation run by editTags gives the same result, as long as the file is unchanged.
 */
export async function previewTags(
  drive: Drive,
  version: string | null,
  mutation: Mutation
): Promise<{ status: 'done'; ledger: Ledger } | { status: 'refused'; reason: string } | { status: 'changed' }> {
  return guarded(async () => {
    const root = await rootOf(drive)
    const current = await readCurrent(root)
    if (current.kind === 'newer') refuse('This file was made by a newer version of this app. It is left alone.')
    if (current.kind === 'damaged') refuse(`The tag file is damaged: ${current.reason} It is not changed. Set it aside to start again.`)
    if (current.version !== version) return { status: 'changed' as const }
    const store: TagStore = current.kind === 'ok' ? structuredClone(current.store) : emptyStore()
    const games = await gameMap(root)
    const result = mutation(store, games)
    if (!result.ok) refuse(result.reason)
    return { status: 'done' as const, ledger: result.ledger }
  })
}

/** Puts back the version before the last save. The version being undone is kept, so undo can be undone. */
export async function undoLastSave(drive: Drive, version: string | null): Promise<EditResult> {
  return guarded(async () => {
    const root = await rootOf(drive)
    const current = await readCurrent(root)
    if (current.kind === 'newer' || current.kind === 'damaged') refuse('The tag file is not in a state that can be undone.')
    if (current.version !== version) return { status: 'changed' }
    const previous = await readPrevious(root)
    if (!previous) refuse('There is no earlier version to put back.')
    if (current.kind === 'ok' && previous.bytes.equals(current.bytes)) refuse('The earlier version is the same as this one.')
    await commit(root, previous.bytes, current)
    return { status: 'done', ledger: { action: 'undo', title: 'Put back the earlier game tags', items: [] } }
  })
}

/**
 * Moves a damaged tag file to a dated name under .rk3326-studio, then starts an empty one. Only ever called after
 * the person presses the button on a damaged file. Nothing is deleted.
 */
export async function setAsideDamaged(drive: Drive, version: string | null): Promise<EditResult> {
  return guarded(async () => {
    const root = await rootOf(drive)
    const current = await readCurrent(root)
    if (current.kind !== 'damaged') refuse('The tag file is not damaged, so there is nothing to set aside.')
    if (current.version !== version) return { status: 'changed' }
    const backup = join(root, BACKUP_FOLDER)
    await ensureFolder(backup)
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
    let target = ''
    for (let n = 0; n < 20; n++) {
      const name = n === 0 ? `tags-set-aside-${stamp}.json` : `tags-set-aside-${stamp}-${n + 1}.json`
      if ((await kindOf(join(backup, name))) === 'missing') {
        target = name
        break
      }
    }
    if (!target) refuse('Too many files were set aside this second. Try again.')
    await rename(join(root, FOLDER, FILE), join(backup, target))
    await commit(root, serialise(emptyStore()), { kind: 'absent', version: null })
    return { status: 'done', ledger: { action: 'set-aside', title: 'Set aside a damaged game tag file and started again', items: [] } }
  })
}

/* ---- The changes themselves. Each one checks its input and edits the store in place. ---- */

const ok = (ledger: Ledger): MutationResult => ({ ok: true, ledger })
const no = (reason: string): MutationResult => ({ ok: false, reason })

function tagNamed(store: TagStore, name: string, except?: string): TagRecord | undefined {
  const key = name.toLocaleLowerCase()
  return store.tags.find((tag) => tag.id !== except && tag.name.toLocaleLowerCase() === key)
}

function findTag(store: TagStore, id: string): TagRecord | undefined {
  return store.tags.find((tag) => tag.id === id)
}

function newTagId(store: TagStore): string {
  for (;;) {
    const id = `t${randomBytes(4).toString('hex')}`
    if (!store.tags.some((tag) => tag.id === id)) return id
  }
}

export function itemsFor(paths: string[], games: Map<string, Game>): LedgerItem[] {
  return paths.slice(0, MAX_LEDGER_ITEMS).map((path) => {
    const game = games.get(path)
    return game ? { name: game.fileName, console: game.consoleFolder } : { name: path.split('/').pop() ?? path }
  })
}

export function createTag(store: TagStore, rawName: unknown, color: unknown): MutationResult {
  const name = cleanName(rawName)
  if (name === null) return no(`A name needs 1 to ${MAX_NAME} characters and no line breaks.`)
  if (!COLOURS.includes(color as Colour)) return no('Choose one of the eight colours.')
  if (store.tags.length >= MAX_TAGS) return no(`There are already ${MAX_TAGS} tags.`)
  if (tagNamed(store, name)) return no(`There is already a tag called "${name}".`)
  store.tags.push({ id: newTagId(store), name, color: color as Colour, extra: {} })
  return ok({ action: 'settings', title: `Made the tag "${name}"`, items: [] })
}

export function renameTag(store: TagStore, id: string, rawName: unknown): MutationResult {
  const tag = findTag(store, id)
  if (!tag) return no('That tag is not in the file any more.')
  const name = cleanName(rawName)
  if (name === null) return no(`A name needs 1 to ${MAX_NAME} characters and no line breaks.`)
  if (name === tag.name) return no('The name is the same.')
  if (tagNamed(store, name, id)) return no(`There is already a tag called "${name}".`)
  const old = tag.name
  tag.name = name
  return ok({ action: 'settings', title: `Renamed the tag "${old}" to "${name}"`, items: [] })
}

export function recolourTag(store: TagStore, id: string, color: unknown): MutationResult {
  const tag = findTag(store, id)
  if (!tag) return no('That tag is not in the file any more.')
  if (!COLOURS.includes(color as Colour)) return no('Choose one of the eight colours.')
  if (tag.color === color) return no('The colour is the same.')
  tag.color = color as Colour
  return ok({ action: 'settings', title: `Changed the colour of the tag "${tag.name}" to ${color}`, items: [] })
}

/** Every game with `from` gets `into` instead, once. Then `from` is removed. */
export function mergeTags(store: TagStore, from: string, into: string, games: Map<string, Game>): MutationResult {
  if (from === into) return no('Choose two different tags.')
  const source = findTag(store, from)
  const target = findTag(store, into)
  if (!source || !target) return no('One of those tags is not in the file any more.')
  const touched: string[] = []
  for (const entry of store.games) {
    const renamed = (list: string[]) => [...new Set(list.map((id) => (id === from ? into : id)))]
    if (entry.off.includes(from)) entry.off = renamed(entry.off)
    if (entry.fromRule.includes(from)) entry.fromRule = renamed(entry.fromRule)
    if (!entry.tags.includes(from)) continue
    touched.push(entry.path)
    entry.tags = renamed(entry.tags)
  }
  for (const rule of store.rules) if (rule.tagId === from) rule.tagId = into
  store.tags = store.tags.filter((tag) => tag.id !== from)
  return ok({
    action: 'settings',
    title: `Merged the tag "${source.name}" into "${target.name}" (${touched.length} ${touched.length === 1 ? 'game' : 'games'})`,
    items: itemsFor(touched, games)
  })
}

/** Removes the tag from every game. No game file is touched. */
export function deleteTag(store: TagStore, id: string): MutationResult {
  const tag = findTag(store, id)
  if (!tag) return no('That tag is not in the file any more.')
  let count = 0
  for (const entry of store.games) {
    const before = entry.tags.length
    entry.tags = entry.tags.filter((tagId) => tagId !== id)
    entry.fromRule = entry.fromRule.filter((tagId) => tagId !== id)
    entry.off = entry.off.filter((tagId) => tagId !== id)
    if (entry.tags.length !== before) count++
  }
  // Rules that give this tag are removed with it. Nothing else is changed.
  store.rules = store.rules.filter((rule) => rule.tagId !== id)
  store.tags = store.tags.filter((t) => t.id !== id)
  return ok({
    action: 'settings',
    title: `Deleted the tag "${tag.name}" from ${count} ${count === 1 ? 'game' : 'games'}. No game file was changed.`,
    items: []
  })
}

/** Adds and removes tags on several games at once. Each game must be on the card now. */
export function setGameTags(
  store: TagStore,
  games: Map<string, Game>,
  gameIds: string[],
  add: string[],
  remove: string[]
): MutationResult {
  if (add.length + remove.length === 0) return no('Choose a tag to add or remove.')
  for (const id of [...add, ...remove]) if (!findTag(store, id)) return no('That tag is not in the file any more.')
  const ids = [...new Set(gameIds)]
  if (ids.length === 0) return no('Choose at least one game.')
  if (ids.some((id) => !games.has(id))) return no('One of the games is not on the card any more. Nothing was changed.')
  const byPath = new Map(store.games.map((entry) => [entry.path, entry]))
  const changed: string[] = []
  for (const id of ids) {
    let entry = byPath.get(id)
    const before = entry ? entry.tags.join(',') : ''
    if (!entry) {
      if (add.length === 0) continue
      if (store.games.length >= MAX_GAMES) return no(`There can be at most ${MAX_GAMES.toLocaleString()} tagged games.`)
      entry = { path: id, tags: [], fromRule: [], off: [], extra: {} }
      store.games.push(entry)
      byPath.set(id, entry)
    }
    const had = new Set(entry.tags)
    const next = new Set(entry.tags.filter((tagId) => !remove.includes(tagId)))
    for (const tagId of add) next.add(tagId)
    entry.tags = [...next]
    // By hand: a tag taken off is remembered so no rule puts it back. A tag set by hand is no longer the rule's.
    for (const tagId of remove) if (had.has(tagId)) entry.off = [...new Set([...entry.off, tagId])]
    for (const tagId of [...add, ...remove]) entry.fromRule = entry.fromRule.filter((x) => x !== tagId)
    for (const tagId of add) entry.off = entry.off.filter((x) => x !== tagId)
    if (entry.tags.join(',') !== before) changed.push(id)
  }
  if (changed.length === 0) return no('Nothing would change.')
  const names = (list: string[]) => list.map((id) => `"${findTag(store, id)?.name ?? id}"`).join(', ')
  const parts = [
    add.length ? `added ${names(add)}` : '',
    remove.length ? `removed ${names(remove)}` : ''
  ].filter(Boolean)
  return ok({
    action: 'settings',
    title: `Tags on ${changed.length} ${changed.length === 1 ? 'game' : 'games'}: ${parts.join('; ')}`,
    items: itemsFor(changed, games)
  })
}

/** Points a missing game's tags at a game that is on the card now. */
export function reconnectGame(store: TagStore, games: Map<string, Game>, missingId: string, gameId: string): MutationResult {
  const entry = store.games.find((g) => g.path === missingId)
  if (!entry) return no('That game has no tags any more.')
  if (games.has(missingId)) return no('That game is on the card, so there is nothing to reconnect.')
  const game = games.get(gameId)
  if (!game) return no('That game is not on the card.')
  const existing = store.games.find((g) => g.path === gameId)
  if (existing && existing !== entry) {
    existing.tags = [...new Set([...existing.tags, ...entry.tags])]
    store.games = store.games.filter((g) => g !== entry)
  } else {
    entry.path = gameId
  }
  return ok({
    action: 'settings',
    title: `Reconnected the tags to "${game.fileName}"`,
    items: itemsFor([gameId], games)
  })
}

/** Forgets the tags of a game whose file is missing. The game is not touched; it wasn't on the card anyway. */
export function dropMissing(store: TagStore, games: Map<string, Game>, missingId: string): MutationResult {
  const entry = store.games.find((g) => g.path === missingId)
  if (!entry) return no('That game has no tags any more.')
  if (games.has(missingId)) return no('That game is on the card, so its tags are kept.')
  store.games = store.games.filter((g) => g !== entry)
  const name = missingId.split('/').pop() ?? missingId
  return ok({ action: 'settings', title: `Dropped the tags of a missing game: ${name}`, items: [{ name }] })
}
