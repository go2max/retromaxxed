import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, open, readFile, rename, rmdir, unlink } from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { join } from 'node:path'
import { findCheatLists, hasCheatIndex } from './cheat-index'
import { listGamesIn, stripExtension } from './listing'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { CheatCode, CheatSaveOutcome, Drive, Game, GameCheats } from './types'

/*
 * Cheats for one game, kept as a RetroArch .cht file: <games partition>/cheats/<console folder>/<game>.cht
 * Only files this app wrote (they carry the marker line) are ever changed. Nothing outside cheats/ is written.
 */

const CHEAT_FOLDER = 'cheats'
const MARKER = 'rk3326_studio'
const MAX_FILE_BYTES = 1024 * 1024
const MAX_CODES = 2000
const MAX_DESCRIPTION = 300
const MAX_CODE = 4000
/** Fields that make a RetroArch "handler" cheat, which this app keeps out of its lists. */
const HANDLER_FIELDS = ['address', 'address_bit_position', 'big_endian', 'handler', 'memory_search_size', 'num_memory', 'value']
const HEX_VERSION = /^[0-9a-f]{64}$/

/** Files that a save is already writing. One save per file at a time, in this process. */
const busy = new Set<string>()

interface Parsed {
  codes: CheatCode[]
  /** Codes that use another handler, or have no code. They are not shown or kept. */
  unsupported: number
  /** True when the file carries this app's marker line. */
  marked: boolean
}

/** A file as it is on the card right now. */
type Current =
  | { kind: 'absent' }
  /** A link, a folder, or a file too big to read. Never read or changed. */
  | { kind: 'blocked' }
  | { kind: 'file'; bytes: Buffer; text: string; version: string }

/** Something on the card is not a plain folder or file, so nothing is done inside it. */
class Unsafe extends Error {}

/* ---- Reading .cht text ---- */

/** Reads .cht text. Null when it isn't a cheat file. Never throws. */
export function parseCheats(text: string): CheatCode[] | null {
  const parsed = parseFile(text)
  return parsed ? parsed.codes : null
}

/** Reads .cht text and also counts the codes that can't be shown or kept. Null when it isn't a cheat file. Never throws. */
export function parseCheatsDetailed(text: string): { codes: CheatCode[]; unsupported: number } | null {
  const parsed = parseFile(text)
  return parsed ? { codes: parsed.codes, unsupported: parsed.unsupported } : null
}

function parseFile(text: string): Parsed | null {
  try {
    if (typeof text !== 'string' || byteLength(text) > MAX_FILE_BYTES) return null
    const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
    const fields = new Map<string, string>()
    for (const raw of source.split(/\r\n|\r|\n/)) {
      const line = raw.trim()
      if (line === '' || line.startsWith('#')) continue
      const equals = line.indexOf('=')
      if (equals <= 0) continue
      const key = line.slice(0, equals).trim()
      if (!/^[A-Za-z0-9_]+$/.test(key)) continue
      fields.set(key, unquote(line.slice(equals + 1).trim()))
    }

    const count = fields.get('cheats')
    if (count === undefined || !/^\d+$/.test(count.trim())) return null
    const total = Number(count.trim())
    if (total > MAX_CODES) return null

    const codes: CheatCode[] = []
    let unsupported = 0
    for (let i = 0; i < total; i++) {
      const prefix = `cheat${i}_`
      const code = fields.get(`${prefix}code`)?.trim() ?? ''
      const handled = HANDLER_FIELDS.some((field) => fields.has(prefix + field))
      if (code === '' || handled || code.length > MAX_CODE) {
        unsupported++
        continue
      }
      codes.push({
        description: Array.from(fields.get(`${prefix}desc`) ?? '').slice(0, MAX_DESCRIPTION).join(''),
        code,
        enabled: ['true', '1'].includes((fields.get(`${prefix}enable`) ?? '').trim().toLowerCase())
      })
    }
    return { codes, unsupported, marked: fields.get(MARKER) === '1' }
  } catch {
    return null
  }
}

function unquote(value: string): string {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1)
  return value.replace(/^"/, '').replace(/"$/, '')
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

/* ---- Writing .cht text ---- */

/** Removes quotes, line breaks and other control characters, and cuts the value to `max` characters. */
function clean(value: string, max: number): string {
  const plain = value.replace(/["\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '')
  return Array.from(plain).slice(0, max).join('')
}

/** The text of a .cht file for these codes. Every value is quoted, and the marker line is there. */
function serialise(codes: CheatCode[]): string {
  const lines = [`cheats = "${codes.length}"`, `${MARKER} = "1"`]
  codes.forEach((item, i) => {
    lines.push(`cheat${i}_desc = "${clean(item.description, MAX_DESCRIPTION)}"`)
    lines.push(`cheat${i}_code = "${item.code}"`)
    lines.push(`cheat${i}_enable = "${item.enabled ? 'true' : 'false'}"`)
  })
  return lines.join('\n') + '\n'
}

/** Checks codes typed or sent to save. Returns clean copies, or null when any is not allowed. */
function validCodes(input: unknown): CheatCode[] | null {
  if (!Array.isArray(input) || input.length > MAX_CODES) return null
  const out: CheatCode[] = []
  for (const item of input) {
    if (typeof item !== 'object' || item === null) return null
    const { description, code, enabled } = item as Record<string, unknown>
    if (typeof description !== 'string' || description.length > MAX_DESCRIPTION) return null
    if (typeof code !== 'string') return null
    const trimmed = code.trim()
    if (trimmed === '' || trimmed.length > MAX_CODE) return null
    // Printable ASCII only, and no quote, because the value is written inside quotes.
    if (!/^[\x20-\x7e]+$/.test(trimmed) || trimmed.includes('"')) return null
    if (typeof enabled !== 'boolean') return null
    out.push({ description: clean(description, MAX_DESCRIPTION), code: trimmed, enabled })
  }
  return out
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/* ---- Typed codes ---- */

export type CodeCheck = { ok: true; code: string } | { ok: false; problem: string }

interface Rule {
  /** One plain sentence with an example of the right shape. */
  problem: string
  check: (tokens: string[]) => string | null
}

const HEX = /^[0-9A-F]+$/
const NES_LETTERS = /^[APZLGITYEOXUKSVN]{6}$|^[APZLGITYEOXUKSVN]{8}$/
const NES_RAW = /^[0-9A-F]{4}(?:\?[0-9A-F]{2})?:[0-9A-F]{2}$/
const GENESIS_LETTERS = /^[ABCDEFGHJKLMNPRSTVWXYZ0-9]{8}$/
const GENESIS_RAW = /^[0-9A-F]{6}:(?:[0-9A-F]{2}|[0-9A-F]{4})$/
const PCE_RAW = /^[0-9A-F]{6}:[0-9A-F]{2}$/

/** Splits typed text into parts. Spaces, commas, plus signs, semicolons and new lines all separate parts. */
function tokensOf(text: string): string[] {
  return text.toUpperCase().split(/[\s,+;]+/).filter((t) => t !== '')
}

/** Dashes are optional between groups, so they are removed before a part is checked. */
function plain(token: string): string {
  return token.replace(/-/g, '')
}

function eachPart(part: (token: string) => string | null): (tokens: string[]) => string | null {
  return (tokens) => {
    if (tokens.length === 0) return null
    const out: string[] = []
    for (const token of tokens) {
      const value = part(token)
      if (value === null) return null
      out.push(value)
    }
    return out.join('+')
  }
}

/** Parts that come in pairs: an address then a value. Each pair is checked as a whole. */
function pairsOf(tokens: string[], second: RegExp): { address: string; value: string }[] | null {
  if (tokens.length < 2 || tokens.length % 2 !== 0) return null
  const pairs: { address: string; value: string }[] = []
  for (let i = 0; i < tokens.length; i += 2) {
    const address = plain(tokens[i]!)
    const value = plain(tokens[i + 1]!)
    if (!/^[0-9A-F]{8}$/.test(address) || !second.test(value)) return null
    pairs.push({ address, value })
  }
  return pairs
}

const RULES: Record<string, Rule> = {
  nes: {
    problem: 'NES codes are 6 or 8 letters, such as AESILIAA, or an address and value such as 8000:01.',
    check: eachPart((t) => {
      const u = plain(t)
      if (NES_LETTERS.test(u)) return u
      return NES_RAW.test(t) ? t : null
    })
  },
  snes: {
    problem: 'SNES codes are 8 letters or numbers, such as 80A5ED01, or a Game Genie code such as C29B-EF0F.',
    check: eachPart((t) => {
      if (/^[0-9A-F]{4}-[0-9A-F]{4}$/.test(t)) return t
      return /^[0-9A-F]{8}$/.test(t) ? t : null
    })
  },
  genesis: {
    problem: 'Genesis codes look like ABCD-EFGH for Game Genie, or FFEF5B:0003 for an address and value.',
    check: eachPart((t) => {
      const u = plain(t)
      if (GENESIS_LETTERS.test(u)) return `${u.slice(0, 4)}-${u.slice(4)}`
      return GENESIS_RAW.test(t) ? t : null
    })
  },
  sms: {
    problem: 'Game Gear and Master System codes look like 00D3-9C09 (Action Replay) or 00B-B19-F79 (Game Genie).',
    check: eachPart((t) => {
      const u = plain(t)
      if (!HEX.test(u)) return null
      if (u.length === 6) return `${u.slice(0, 3)}-${u.slice(3)}`
      if (u.length === 9) return `${u.slice(0, 3)}-${u.slice(3, 6)}-${u.slice(6)}`
      if (u.length === 8) return `${u.slice(0, 4)}-${u.slice(4)}`
      return null
    })
  },
  gb: {
    problem: 'Game Boy codes look like 01043DD1 (GameShark) or 1EC-86B (Game Genie).',
    check: eachPart((t) => {
      const u = plain(t)
      if (!HEX.test(u)) return null
      if (u.length === 8) return u
      if (u.length === 6) return `${u.slice(0, 3)}-${u.slice(3)}`
      if (u.length === 9) return `${u.slice(0, 3)}-${u.slice(3, 6)}-${u.slice(6)}`
      return null
    })
  },
  gba: {
    problem: 'Game Boy Advance codes look like 83001CD0+FFFF: an 8-digit address, a plus sign, then a 4-digit value.',
    check: (tokens) => {
      if (tokens.length === 1) {
        // Twelve or sixteen digits typed together are one address and value (8 + 4, or 8 + 8).
        const u = plain(tokens[0]!)
        if (!/^[0-9A-F]{12}$|^[0-9A-F]{16}$/.test(u)) return null
        return `${u.slice(0, 8)}+${u.slice(8)}`
      }
      if (tokens.length < 2 || tokens.length % 2 !== 0) return null
      const out: string[] = []
      for (let i = 0; i < tokens.length; i += 2) {
        const address = plain(tokens[i]!)
        const value = plain(tokens[i + 1]!)
        if (!/^[0-9A-F]{8}$/.test(address) || !/^[0-9A-F]{4}$|^[0-9A-F]{8}$/.test(value)) return null
        out.push(address, value)
      }
      return out.join('+')
    }
  },
  psx: {
    problem: 'PlayStation codes look like 8008D8FC+0009: an 8-digit address, a plus sign, then a 4-digit value.',
    check: (tokens) => {
      const pairs = pairsOf(tokens, /^[0-9A-F]{4}$/)
      return pairs === null ? null : pairs.flatMap((p) => [p.address, p.value]).join('+')
    }
  },
  n64: {
    problem: 'Nintendo 64 codes look like 811DE9A0 0400: an 8-digit address, a space, then a 4-digit value.',
    check: (tokens) => {
      const pairs = pairsOf(tokens, /^[0-9A-F]{4}$/)
      return pairs === null ? null : pairs.map((p) => `${p.address} ${p.value}`).join('+')
    }
  },
  pce: {
    problem: 'PC Engine codes look like F8206E:09: a 6-digit address, a colon, then a 2-digit value.',
    check: eachPart((t) => (PCE_RAW.test(t) ? t : null))
  },
  other: {
    problem: 'Codes for this console are groups of letters and numbers, such as 16045974+00A0.',
    check: eachPart((t) => {
      const u = plain(t)
      return /^[0-9A-F]{2,8}$/.test(u) ? u : null
    })
  }
}

function ruleFor(consoleFolder: string): Rule {
  switch (String(consoleFolder).toLowerCase()) {
    case 'nes':
    case 'famicom':
      return RULES.nes!
    case 'snes':
    case 'sfc':
    case 'snes-hacks':
      return RULES.snes!
    case 'genesis':
    case 'megadrive':
      return RULES.genesis!
    case 'mastersystem':
    case 'gamegear':
      return RULES.sms!
    case 'gb':
    case 'gbc':
    case 'sgb':
      return RULES.gb!
    case 'gba':
      return RULES.gba!
    case 'pcengine':
    case 'pcenginecd':
    case 'turbografx':
    case 'turbografxcd':
    case 'supergrafx':
      return RULES.pce!
    case 'psx':
      return RULES.psx!
    case 'n64':
      return RULES.n64!
    default:
      return RULES.other!
  }
}

/**
 * Tidies a typed code for a console, or says in plain words what is wrong with it.
 * Accepts lower case, spaces, dashes, several lines, and "+" or commas between parts. Gives one string joined the way
 * the public collection writes that console. Never changes a letter or digit to another one.
 */
export function checkCode(consoleFolder: string, typed: string): CodeCheck {
  const rule = ruleFor(consoleFolder)
  if (typeof typed !== 'string' || typed.trim() === '') return { ok: false, problem: rule.problem }
  if (typed.length > 20000) return { ok: false, problem: rule.problem }
  const code = rule.check(tokensOf(typed))
  if (code === null || code.length > MAX_CODE) return { ok: false, problem: rule.problem }
  return { ok: true, code }
}

/* ---- The card ---- */

/** Finds the game in the current listing. Null when it isn't there. */
async function locate(drive: Drive, gameId: string): Promise<{ root: string; game: Game } | null> {
  const partitions = gamesPartitions(drive)
  if (partitions.length === 0) return null
  let root: string | null = null
  let localId = gameId
  if (partitions.length === 1) {
    root = partitions[0]!.mountPath
  } else {
    const owner = partitions.find((p) => gameId.startsWith(`${p.label}/`))
    if (owner) {
      root = owner.mountPath
      localId = gameId.slice(owner.label!.length + 1)
    }
  }
  if (root === null) return null
  const listing = await listGamesIn(root, { titles: true })
  const game = listing.games.find((g) => g.id === localId)
  return game ? { root, game } : null
}

interface Paths {
  cheatsDir: string
  dir: string
  path: string
  /** Shown to the person, always with "/". */
  display: string
}

function pathsFor(root: string, game: Game): Paths {
  const stem = stripExtension(game.fileName)
  const cheatsDir = join(root, CHEAT_FOLDER)
  const dir = join(cheatsDir, game.consoleFolder)
  return {
    cheatsDir,
    dir,
    path: join(dir, `${stem}.cht`),
    display: `${CHEAT_FOLDER}/${game.consoleFolder}/${stem}.cht`
  }
}

/** Checks the cheats folder and the console folder inside it are plain folders. Returns 'missing' when one doesn't exist. */
async function checkFolders(paths: Paths): Promise<'ok' | 'missing'> {
  for (const folder of [paths.cheatsDir, paths.dir]) {
    const info = await lstatOrNull(folder)
    if (info === null) return 'missing'
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Unsafe()
  }
  return 'ok'
}

async function lstatOrNull(path: string): Promise<Stats | null> {
  try {
    return await lstat(path)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw error
  }
}

async function readCurrent(path: string): Promise<Current> {
  const info = await lstatOrNull(path)
  if (info === null) return { kind: 'absent' }
  if (info.isSymbolicLink() || !info.isFile() || info.size > MAX_FILE_BYTES) return { kind: 'blocked' }
  const bytes = await readFile(path)
  if (bytes.length > MAX_FILE_BYTES) return { kind: 'blocked' }
  return { kind: 'file', bytes, text: bytes.toString('utf8'), version: sha256(bytes) }
}

/**
 * A game's saved cheats and the matching public lists. Null when the game isn't on the card, or its console can't use cheats.
 * `locked` means the file is not one this app made or can read; its codes are still shown.
 */
export async function readGameCheats(drive: Drive, gameId: string): Promise<GameCheats | null> {
  try {
    if (!checkDrive(drive).ok || typeof gameId !== 'string') return null
    const found = await locate(drive, gameId)
    if (!found || !hasCheatIndex(found.game.consoleFolder)) return null
    const { root, game } = found
    const paths = pathsFor(root, game)
    const lists = await findCheatLists(game.consoleFolder, game.fileName, game.title)
    const base = { gameId, file: paths.display, lists }

    let current: Current
    try {
      if ((await checkFolders(paths)) === 'missing') return { ...base, codes: [], version: null, locked: false }
      current = await readCurrent(paths.path)
    } catch (error) {
      if (error instanceof Unsafe) return { ...base, codes: [], version: null, locked: true }
      throw error
    }
    if (current.kind === 'absent') return { ...base, codes: [], version: null, locked: false }
    if (current.kind === 'blocked') return { ...base, codes: [], version: null, locked: true }
    const parsed = parseFile(current.text)
    if (!parsed) return { ...base, codes: [], version: current.version, locked: true }
    return {
      ...base,
      codes: parsed.codes,
      version: current.version,
      locked: !parsed.marked || parsed.unsupported > 0
    }
  } catch {
    return null
  }
}

/**
 * Writes the game's cheat file. Only ever writes files this app made, inside the "cheats" folder.
 * `version` is the one from the last read; if the file on the card has changed since, nothing is written.
 */
export async function saveGameCheats(
  drive: Drive,
  gameId: string,
  codes: CheatCode[],
  version: string | null
): Promise<CheatSaveOutcome> {
  try {
    if (!checkDrive(drive).ok || typeof gameId !== 'string') return failed('other')
    const list = validCodes(codes)
    if (list === null) return failed('invalid')
    if (version !== null && (typeof version !== 'string' || !HEX_VERSION.test(version))) return failed('invalid')
    const found = await locate(drive, gameId)
    if (!found || !hasCheatIndex(found.game.consoleFolder)) return failed('other')
    const { root, game } = found
    const paths = pathsFor(root, game)
    if (busy.has(paths.path)) return failed('other')
    busy.add(paths.path)
    try {
      return await write(gameId, game, paths, list, version)
    } finally {
      busy.delete(paths.path)
    }
  } catch (error) {
    return failed(reasonOf(error))
  }
}

function failed(reason: 'invalid' | 'other' | 'card-full' | 'card-removed'): CheatSaveOutcome {
  return { status: 'failed', reason }
}

/** A plain reason for an error from the card. Missing or failing cards say so; full cards say so. */
function reasonOf(error: unknown): 'card-full' | 'card-removed' | 'other' {
  if (error instanceof Unsafe) return 'other'
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOSPC') return 'card-full'
  if (code === 'ENOENT' || code === 'EIO' || code === 'ENXIO' || code === 'ENODEV') return 'card-removed'
  return 'other'
}

async function write(
  gameId: string,
  game: Game,
  paths: Paths,
  list: CheatCode[],
  version: string | null
): Promise<CheatSaveOutcome> {
  await checkFolders(paths)
  const before = await readCurrent(paths.path)
  if (before.kind === 'blocked') return { status: 'locked' }
  if (before.kind === 'absent') {
    // Nothing there now: fine only if nothing was there when the codes were read.
    if (version !== null) return { status: 'changed' }
  } else {
    if (version === null || before.version !== version) return { status: 'changed' }
    const parsed = parseFile(before.text)
    if (!parsed || !parsed.marked || parsed.unsupported > 0) return { status: 'locked' }
  }

  const text = serialise(list)
  const bytes = Buffer.from(text, 'utf8')
  // A bigger file could never be opened again by this app.
  if (bytes.length > MAX_FILE_BYTES) return failed('invalid')
  const created: string[] = []
  const temp = join(paths.dir, `.rk3326-cheats-${randomBytes(8).toString('hex')}.tmp`)
  let changed = false
  try {
    if ((await lstatOrNull(paths.cheatsDir)) === null) {
      await mkdir(paths.cheatsDir)
      created.push(paths.cheatsDir)
    }
    if ((await lstatOrNull(paths.dir)) === null) {
      await mkdir(paths.dir)
      created.push(paths.dir)
    }

    const handle = await open(temp, 'wx')
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
    if (!(await readFile(temp)).equals(bytes)) throw new Unsafe()

    // Checked again just before the rename: the file must still be the one that was read.
    const now = await readCurrent(paths.path)
    const same = before.kind === 'absent' ? now.kind === 'absent' : now.kind === 'file' && now.version === before.version
    if (!same) {
      changed = true
      throw new Unsafe()
    }
    await rename(temp, paths.path)
  } catch (error) {
    await unlink(temp).catch(() => {})
    for (const folder of created.reverse()) await rmdir(folder).catch(() => {})
    if (changed) return { status: 'changed' }
    throw error
  }

  const saved = parseFile(text)
  return {
    status: 'saved',
    cheats: {
      gameId,
      codes: saved?.codes ?? list,
      version: sha256(bytes),
      locked: false,
      file: paths.display,
      lists: await findCheatLists(game.consoleFolder, game.fileName, game.title)
    }
  }
}
