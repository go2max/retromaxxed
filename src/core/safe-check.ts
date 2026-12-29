/**
 * "Check this card" (#362): the list, its order, the saved run and the words for each file. Pure logic only.
 * The main process reads files and asks the service; this file decides what is asked, in what order, and what is said.
 */
import { couldntAskWords, isSha256, verdictWords, type FileKind, type Verdict } from './safe-files'

export const RUN_FILE = 'safe-check-run.json'
const ARCHIVE = /\.(zip|7z|rar)$/i

export interface CheckItem {
  /** Position in the list, from 0. The window uses this, never a path. */
  index: number
  kind: FileKind
  /** File name, as the card has it. Untrusted text: shown as text only. */
  name: string
  /** Console name for the row, or "Ports" for programs. Plain text. */
  consoleName: string
  /** Path from the games partition, "/" separated. Kept on this computer only; never sent to the window. */
  rel: string
  /** SHA-256 once it has been read; null when the file could not be read. */
  sha: string | null
  /** True when the file could not be read. Shown as "Couldn't read this file", never as fine. */
  unreadable: boolean
  verdict: Verdict | null
  checkedAt: string | null
}

export interface CheckRun {
  version: 1
  /** Which card this list is for: drive id and fingerprint. Another card never reuses it. */
  card: string
  startedAt: string
  items: CheckItem[]
}

/** Programs first, then archives, then games. Within each group, by path, so the order is the same every time. */
const GROUP_ORDER: Record<FileKind, number> = { program: 0, archive: 1, game: 2 }

/** What kind of file a listed file is. Anything in the ports folder is a program, whatever its name. */
export function kindOf(consoleFolder: string, fileName: string): FileKind {
  if (consoleFolder.toLowerCase() === 'ports') return 'program'
  if (ARCHIVE.test(fileName)) return 'archive'
  return 'game'
}

/** Orders the items: programs, archives, games. Returns new objects with index set from the new order. */
export function orderItems(items: Omit<CheckItem, 'index'>[]): CheckItem[] {
  const sorted = [...items].sort((a, b) => {
    if (GROUP_ORDER[a.kind] !== GROUP_ORDER[b.kind]) return GROUP_ORDER[a.kind] - GROUP_ORDER[b.kind]
    return a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0
  })
  return sorted.map((item, index) => ({ ...item, index }))
}

/** The words the window shows for one file. Never "fine" for a file we could not read or have not asked about. */
export function itemWords(item: CheckItem): string {
  if (item.unreadable) return "Couldn't read this file"
  if (!item.verdict) return 'Not checked yet'
  return verdictWords(item.verdict)
}

/** Counts for the summary line. Every count comes from the saved items, so a restart shows the same numbers. */
export function tally(run: CheckRun): {
  total: number
  checked: number
  warned: number
  unreadable: number
  left: number
} {
  let checked = 0
  let warned = 0
  let unreadable = 0
  for (const item of run.items) {
    if (item.unreadable) unreadable++
    if (item.verdict && item.verdict.kind !== 'couldnt-ask' && item.verdict.kind !== 'not-checked') checked++
    if (item.verdict?.kind === 'warned') warned++
  }
  const left = run.items.filter((i) => !i.unreadable && (!i.verdict || i.verdict.kind === 'couldnt-ask' || i.verdict.kind === 'not-checked')).length
  return { total: run.items.length, checked, warned, unreadable, left }
}

/** The three kinds, in the order they are checked. */
export const CHECK_KINDS: readonly FileKind[] = ['program', 'archive', 'game']

/**
 * The next file to ask about, in list order. Null when nothing is left to ask. `kinds` limits the question to some
 * kinds (the "Let me decide" way can leave some out); the default is all three.
 */
export function nextToAsk(run: CheckRun, kinds: readonly FileKind[] = CHECK_KINDS): CheckItem | null {
  return (
    run.items.find(
      (i) =>
        kinds.includes(i.kind) &&
        !i.unreadable &&
        i.sha !== null &&
        (!i.verdict || i.verdict.kind === 'couldnt-ask' || i.verdict.kind === 'not-checked')
    ) ?? null
  )
}

/** A saved run, read back. Anything damaged or for another card is dropped; a damaged run starts again. */
export function readRun(text: string | null, card: string): CheckRun | null {
  if (!text) return null
  let raw: any
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!raw || raw.version !== 1 || raw.card !== card || !Array.isArray(raw.items)) return null
  const items: CheckItem[] = []
  for (const r of raw.items) {
    if (!r || typeof r !== 'object') continue
    if (typeof r.rel !== 'string' || typeof r.name !== 'string') continue
    if (r.kind !== 'program' && r.kind !== 'archive' && r.kind !== 'game') continue
    const sha = typeof r.sha === 'string' && isSha256(r.sha) ? r.sha : null
    items.push({
      index: items.length,
      kind: r.kind,
      name: r.name,
      consoleName: typeof r.consoleName === 'string' ? r.consoleName : '',
      rel: r.rel,
      sha,
      unreadable: r.unreadable === true || sha === null,
      verdict: validVerdict(r.verdict) ? r.verdict : null,
      checkedAt: typeof r.checkedAt === 'string' ? r.checkedAt : null,
    })
  }
  return { version: 1, card, startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : '', items }
}

function validVerdict(v: unknown): v is Verdict {
  if (!v || typeof v !== 'object') return false
  const kind = (v as { kind?: unknown }).kind
  return kind === 'no-report' || kind === 'not-known' || kind === 'warned' || kind === 'couldnt-ask' || kind === 'not-checked' || kind === 'known-good-official'
}

const PROGRAM_NAME = /\.(sh|elf|exe|bat|appimage)$/i

/** The kind of a file by its name, for a file that is not yet in a console folder. Programs are never archives or games. */
export function kindOfName(name: string): FileKind {
  if (PROGRAM_NAME.test(name)) return 'program'
  if (ARCHIVE.test(name)) return 'archive'
  return 'game'
}

/**
 * What a checked file means for copying (#362). `block` is a sentence for a file that is not copied; `note` is a plain
 * line for one that is. Nothing here is "safe": a file that is not known there is only "not known".
 * - A warned file is never copied.
 * - No key, no yes or no internet blocks nothing: the file is copied and says "Not checked".
 * - A program whose answer is still due (limit, slow, server) waits. A game or archive goes on and is marked later.
 */
export function safetyFor(v: Verdict, kind: FileKind): { block: string | null; note: string | null } {
  if (v.kind === 'warned') return { block: `This file is flagged: ${verdictWords(v)}. It isn't copied.`, note: null }
  if (v.kind === 'not-checked') return { block: null, note: 'Not checked. Nothing was asked, so nothing was blocked.' }
  if (v.kind === 'couldnt-ask' && (v.reason === 'no-internet' || v.reason === 'bad-key')) {
    return { block: null, note: `Not checked: ${couldntAskWords(v.reason)}. Nothing was blocked.` }
  }
  if (v.kind === 'couldnt-ask') {
    if (kind === 'program') {
      return { block: `This program has no answer yet (${couldntAskWords(v.reason)}), so it isn't copied yet. Try again later.`, note: null }
    }
    return { block: null, note: `Not checked yet: ${couldntAskWords(v.reason)}. It is marked when the answer comes.` }
  }
  return { block: null, note: verdictWords(v) }
}
