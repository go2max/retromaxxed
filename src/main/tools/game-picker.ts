/**
 * Pocket Library Builder: proposes a small set of games from the card and copies it to a new folder on the computer.
 * The window only ever sends choices and card ids, and only ever gets ids, names, sizes and reasons back.
 */
import { readFile, stat } from 'node:fs/promises'
import { checkDrive } from '../../core/safety'
import { normaliseText } from '../../core/search'
import { checkSet, pickGames, type Choices } from '../../core/picker-select'
import { scanForPicker, type PickerCandidate, type PickerScan } from '../../core/picker-scan'
import { copyPicks, reasonText } from '../../core/picker-copy'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'
import type { Drive } from '../../core/types'

const MAX_IDS = 20_000
const MAX_ID_LENGTH = 512
const MAX_CHOICES_BYTES = 4 * 1024 * 1024
const CACHE_MS = 60_000

/** Checks what the window sends. Anything that isn't exactly the expected shape is refused. */
function parseChoices(raw: unknown): Choices | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  const int = (v: unknown, min: number, max: number): number | undefined =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max ? v : undefined
  const ids = (v: unknown): string[] | null => {
    if (!Array.isArray(v) || v.length > MAX_IDS) return null
    const out: string[] = []
    for (const item of v) {
      if (!validId(item)) return null
      out.push(item)
    }
    return out
  }
  const totalBytes = r.totalBytes === null ? null : int(r.totalBytes, 1_000_000, 2_000_000_000_000)
  const perConsole = r.perConsole === null ? null : int(r.perConsole, 1, 100_000)
  const seed = int(r.seed, 0, 2_147_483_647)
  const always = ids(r.always)
  const never = ids(r.never)
  if (totalBytes === undefined || perConsole === undefined || seed === undefined || always === null || never === null) return null
  if (typeof r.oneVersion !== 'boolean') return null
  let consoles: string[] | null = null
  if (r.consoles !== null) {
    if (!Array.isArray(r.consoles) || r.consoles.length > 500) return null
    consoles = []
    for (const folder of r.consoles) {
      if (typeof folder !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(folder)) return null
      consoles.push(folder.toLowerCase())
    }
  }
  return { totalBytes, perConsole, consoles, oneVersion: r.oneVersion, always, never, seed }
}

/** A card id: relative, with "/" separators, and never a path out of the card. */
function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_ID_LENGTH &&
    !value.startsWith('/') &&
    !value.includes('\\') &&
    !value.split('/').includes('..') &&
    !/^[A-Za-z]:/.test(value)
  )
}

function idsFrom(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_IDS) return null
  return raw.every(validId) ? (raw as string[]) : null
}

/** The scan is kept for a minute, so changing a limit or re-rolling doesn't read the card again. */
const cache = new Map<string, { at: number; scan: PickerScan }>()

function cacheKey(drive: Drive): string {
  return `${drive.id}|${drive.partitions.map((p) => `${p.label}:${p.mountPath}`).join('|')}`
}

async function scanCached(drive: Drive): Promise<PickerScan> {
  const key = cacheKey(drive)
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.scan
  const scan = await scanForPicker(drive)
  cache.set(key, { at: Date.now(), scan })
  return scan
}

function refusedSafety(drive: Drive): { status: 'refused'; reason: string } | null {
  const safe = checkDrive(drive)
  return safe.ok ? null : { status: 'refused', reason: safe.reason }
}

const propose: ToolAction = async (context: ToolContext, args) => {
  const choices = parseChoices(args)
  if (!choices) return { status: 'refused', reason: 'Those choices are not valid. Check the numbers and try again.' }
  const refused = refusedSafety(context.drive)
  if (refused) return refused
  const scan = await scanCached(context.drive)
  const proposal = pickGames(scan.candidates, choices)
  const consoles = new Map<string, { folder: string; name: string; games: number }>()
  for (const p of proposal.picks) {
    const entry = consoles.get(p.consoleFolder) ?? { folder: p.consoleFolder, name: p.consoleName, games: 0 }
    entry.games++
    consoles.set(p.consoleFolder, entry)
  }
  return {
    status: 'ok',
    picks: proposal.picks.map((p) => ({ id: p.id, title: p.title, console: p.consoleName, consoleFolder: p.consoleFolder, bytes: p.bytes, reason: p.reason, checks: p.checks })),
    counted: proposal.counted,
    leftOut: proposal.leftOut.slice(0, 200),
    leftOutCount: proposal.leftOut.length,
    notes: [...proposal.notes, ...scan.notes],
    consoles: [...consoles.values()].sort((a, b) => a.name.localeCompare(b.name)),
    cardConsoles: scan.consoles.map((c) => ({ folder: c.folder, name: c.name, games: c.games })),
    cardGames: scan.total,
    withoutRating: scan.withoutRating,
    withoutGenre: scan.withoutGenre,
    withoutEntry: scan.withoutEntry,
    arcadePicked: proposal.picks.some((p) => p.checks.length > 0)
  }
}

const search: ToolAction = async (context, args) => {
  if (typeof args !== 'object' || args === null) return []
  const { text } = args as { text?: unknown }
  if (typeof text !== 'string' || text.length > 200) return []
  const needle = normaliseText(text)
  if (needle === '') return []
  const refused = refusedSafety(context.drive)
  if (refused) return []
  const scan = await scanCached(context.drive)
  const out: { id: string; title: string; console: string; bytes: number }[] = []
  for (const c of scan.candidates) {
    if (!normaliseText(c.title).includes(needle)) continue
    out.push({ id: c.id, title: c.title, console: c.consoleName, bytes: c.files.reduce((s, f) => s + f.size, 0) })
    if (out.length === 50) break
  }
  return out
}

const total: ToolAction = async (context, args) => {
  if (typeof args !== 'object' || args === null) return { status: 'refused', reason: 'Those choices are not valid.' }
  const { ids, choices: rawChoices } = args as { ids?: unknown; choices?: unknown }
  const choices = parseChoices(rawChoices)
  const list = idsFrom(ids)
  if (!choices || !list) return { status: 'refused', reason: 'Those choices are not valid.' }
  const refused = refusedSafety(context.drive)
  if (refused) return refused
  const scan = await scanCached(context.drive)
  const check = checkSet(scan.candidates, choices, list)
  return { status: 'ok', counted: check.counted, games: check.games, problems: check.problems, ok: check.ok }
}

const copy: ToolAction = async (context, args) => {
  if (typeof args !== 'object' || args === null) return { status: 'refused', reason: 'Those choices are not valid.' }
  const { ids, choices: rawChoices } = args as { ids?: unknown; choices?: unknown }
  const choices = parseChoices(rawChoices)
  const list = idsFrom(ids)
  if (!choices || !list || list.length === 0) return { status: 'refused', reason: 'Pick at least one game first.' }
  const refused = refusedSafety(context.drive)
  if (refused) return refused

  // A fresh read of the card: the copy must work from what is on it now.
  const scan = await scanForPicker(context.drive)
  const check = checkSet(scan.candidates, choices, list)
  if (!check.ok) return { status: 'refused', reason: check.problems[0]! }

  const parent = await context.askOpen([], { folder: true })
  if (parent.length === 0) return { status: 'nothing' }
  const parentPath = parent[0]!
  const info = await stat(parentPath).catch(() => null)
  if (!info?.isDirectory()) return { status: 'refused', reason: "That folder can't be used. Choose another." }

  const byId = new Map(scan.candidates.map((c) => [c.id, c]))
  const picks = [...new Set(list)].map((id) => byId.get(id)!).filter(Boolean) as PickerCandidate[]
  const roots = scan.roots
  const outcome = await context.change(() =>
    copyPicks({
      cardRoots: roots,
      picks,
      choices,
      parent: parentPath,
      signal: context.signal,
      progress: (done, all) => context.progress(done, all),
      now: new Date()
    })
  )
  if (outcome.status === 'refused') return outcome

  const copied = new Set(outcome.copied)
  const items = picks
    .filter((p) => copied.has(p.id))
    .slice(0, 300)
    .map((p) => ({ name: p.title, console: p.consoleName, to: outcome.folder }))
  const result = outcome.status === 'done' ? 'done' : outcome.status === 'partly' ? 'partly' : 'failed'
  // The copy only reads the card: its note is kept on this computer, never written to the card.
  await context.record({
    action: 'copy',
    title: `Copied ${copied.size} games to a new folder`,
    items,
    reason: copied.size > items.length ? `${copied.size - items.length} more games are listed in ${outcome.folder}/pocket-library.json` : undefined,
    result,
    undo: `To undo, delete the new folder "${outcome.folder}" yourself. Nothing on the card was changed.`
  }, { onCard: false })
  return {
    status: outcome.status,
    folder: outcome.folder,
    copied: copied.size,
    counted: outcome.counted,
    bytes: outcome.bytes,
    notCopied: outcome.notCopied.slice(0, 500).map((n) => ({ title: n.title, reason: reasonText(n.reason) })),
    notCopiedCount: outcome.notCopied.length,
    notes: outcome.notes
  }
}

const loadChoices: ToolAction = async (context) => {
  const picked = await context.askOpen(['json'])
  if (picked.length === 0) return { status: 'nothing' }
  const info = await stat(picked[0]!).catch(() => null)
  if (!info?.isFile() || info.size > MAX_CHOICES_BYTES) return { status: 'refused', reason: "That file can't be read as saved choices." }
  let data: unknown
  try {
    data = JSON.parse(await readFile(picked[0]!, 'utf8'))
  } catch {
    return { status: 'refused', reason: "That file can't be read as saved choices." }
  }
  const raw = data as Record<string, unknown>
  const choices = parseChoices({
    totalBytes: raw.totalBytes ?? null,
    perConsole: raw.perConsole ?? null,
    consoles: raw.consoles ?? null,
    oneVersion: raw.oneVersion,
    always: raw.always,
    never: raw.never,
    seed: raw.seed
  })
  if (!choices || raw.format !== 1) return { status: 'refused', reason: "That file can't be read as saved choices." }
  return { status: 'ok', choices }
}

export const tool: MainTool = {
  id: 'game-picker',
  actions: { propose, search, total, copy, loadChoices }
}
