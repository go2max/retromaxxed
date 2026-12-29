/**
 * The List of Patches (data/patches.json): fixes found on real cards. Read with a strict reader: an entry the reader
 * doesn't fully understand is refused, and the refusal says why. The app never runs anything from the list. An entry
 * can only ask for a change the app already knows how to make, and only an entry in a state other than "idea" is
 * offered as a fix. "idea" entries are shown to read only.
 * See docs/maintainers/patches.md for the form.
 */

/** The only kinds of change an entry may ask for. Each one is an existing, previewed action in the app. */
export const PATCH_KINDS = ['setting', 'card-repair', 'cue-names', 'open-tool', 'steps'] as const
export type PatchKind = (typeof PATCH_KINDS)[number]

export const PATCH_STATES = ['idea', 'repaired-on-copy', 'tried-on-handheld', 'confirmed', 'confirmed-on-copy'] as const
export type PatchState = (typeof PATCH_STATES)[number]

const MAX_TEXT = 400
const MAX_LIST = 12
const MAX_WORDS = 20
const ID = /^[a-z0-9][a-z0-9-]{2,59}$/
const SHA256 = /^[0-9a-f]{64}$/

export interface PatchSource {
  title: string
  url: string
}

export type PatchChange =
  | { kind: 'setting'; setting: string; value: string }
  | { kind: 'card-repair' }
  | { kind: 'cue-names' }
  | { kind: 'open-tool'; tool: string }
  | { kind: 'steps'; steps: string[] }

export interface PatchEntry {
  id: string
  title: string
  /** The exact words the person sees on the screen. */
  seen: string
  /** Other words a person might type to find this entry. */
  words: string[]
  cause: string
  /** How we know, in plain words. */
  proof: string
  system: string
  emulator: string
  /** The file it is about, when it is about one file: name, bytes and SHA-256. */
  file: { name: string; bytes: number; sha256: string } | null
  change: PatchChange
  check: string
  undo: string
  state: PatchState
  sources: PatchSource[]
  /** True for "idea" entries: shown to read, never offered as a fix. */
  readOnly: boolean
}

export interface PatchList {
  entries: PatchEntry[]
  /** Entries the reader refused, with the reason. Shown to a maintainer, never run. */
  refused: { id: string; reason: string }[]
}

type Json = Record<string, unknown>

function isObject(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function text(v: unknown, max = MAX_TEXT): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  if (t.length === 0 || t.length > max) return null
  // Hidden or direction-changing characters are refused: the words must read exactly as they are.
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(t)) return null
  return t
}

function textList(v: unknown, max: number): string[] | null {
  if (!Array.isArray(v) || v.length > max) return null
  const out: string[] = []
  for (const item of v) {
    const t = text(item, 200)
    if (t === null) return null
    out.push(t)
  }
  return out
}

function readChange(v: unknown): { change: PatchChange } | { reason: string } {
  if (!isObject(v)) return { reason: 'the change is not an object' }
  switch (v.kind) {
    case 'setting': {
      const setting = text(v.setting, 60)
      const value = text(v.value, 40)
      if (!setting || !value) return { reason: 'a setting change needs a setting id and a value' }
      return { change: { kind: 'setting', setting, value } }
    }
    case 'card-repair':
      return { change: { kind: 'card-repair' } }
    case 'cue-names':
      return { change: { kind: 'cue-names' } }
    case 'open-tool': {
      const tool = text(v.tool, 60)
      if (!tool || !/^[a-z0-9-]+$/.test(tool)) return { reason: 'the tool id is not a plain id' }
      return { change: { kind: 'open-tool', tool } }
    }
    case 'steps': {
      const steps = textList(v.steps, MAX_LIST)
      if (!steps || steps.length === 0) return { reason: 'steps needs one to twelve plain sentences' }
      return { change: { kind: 'steps', steps } }
    }
    default:
      return { reason: `the kind of change "${String(v.kind)}" is not one the app knows` }
  }
}

function readFile(v: unknown): { file: PatchEntry['file'] } | { reason: string } {
  if (v === null || v === undefined) return { file: null }
  if (!isObject(v)) return { reason: 'the file is not an object' }
  const name = text(v.name, 120)
  if (!name) return { reason: 'the file has no name' }
  if (typeof v.bytes !== 'number' || !Number.isSafeInteger(v.bytes) || v.bytes <= 0) return { reason: 'the file size is not a whole number of bytes' }
  if (typeof v.sha256 !== 'string' || !SHA256.test(v.sha256)) return { reason: 'the SHA-256 is not 64 lower-case hex characters' }
  return { file: { name, bytes: v.bytes, sha256: v.sha256 } }
}

function readSources(v: unknown): PatchSource[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_LIST) return null
  const out: PatchSource[] = []
  for (const s of v) {
    if (!isObject(s)) return null
    const title = text(s.title, 200)
    const url = text(s.url, 300)
    if (!title || !url || !/^https:\/\/[^\s]+$/.test(url)) return null
    out.push({ title, url })
  }
  return out
}

/** Reads one entry. Returns the reason it is refused, or the entry. */
export function readEntry(raw: unknown): { entry: PatchEntry } | { id: string; reason: string } {
  if (!isObject(raw)) return { id: '?', reason: 'the entry is not an object' }
  const id = typeof raw.id === 'string' ? raw.id : '?'
  const fail = (reason: string) => ({ id, reason })
  if (!ID.test(id)) return fail('the id is not a plain id')
  const title = text(raw.title, 120)
  const seen = text(raw.seen)
  const cause = text(raw.cause)
  const proof = text(raw.proof)
  const system = text(raw.system, 60)
  const emulator = text(raw.emulator, 80)
  const check = text(raw.check)
  const undo = text(raw.undo)
  if (!title || !seen || !cause || !proof || !system || !emulator || !check || !undo) return fail('a plain sentence field is missing, empty or too long')
  const words = textList(raw.words, MAX_WORDS)
  if (!words) return fail('the search words are not a short list of plain words')
  if (typeof raw.state !== 'string' || !(PATCH_STATES as readonly string[]).includes(raw.state)) return fail('the state is not one the list knows')
  const state = raw.state as PatchState
  const sources = readSources(raw.sources)
  if (!sources) return fail('sources need a title and an https link each')
  const file = readFile(raw.file)
  if ('reason' in file) return fail(file.reason)
  const change = readChange(raw.change)
  if ('reason' in change) return fail(change.reason)
  return {
    entry: {
      id,
      title,
      seen,
      words,
      cause,
      proof,
      system,
      emulator,
      file: file.file,
      change: change.change,
      check,
      undo,
      state,
      sources,
      readOnly: state === 'idea'
    }
  }
}

/** Reads the whole list. A file that isn't a list at all gives no entries and one refusal. */
export function readPatchList(text: string): PatchList {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { entries: [], refused: [{ id: '(file)', reason: 'the file is not valid JSON' }] }
  }
  if (!isObject(parsed) || parsed.format !== 1 || !Array.isArray(parsed.patches)) {
    return { entries: [], refused: [{ id: '(file)', reason: 'the file is not format 1 with a list of patches' }] }
  }
  const entries: PatchEntry[] = []
  const refused: PatchList['refused'] = []
  const ids = new Set<string>()
  for (const raw of parsed.patches) {
    const result = readEntry(raw)
    if ('entry' in result) {
      if (ids.has(result.entry.id)) refused.push({ id: result.entry.id, reason: 'the id is used twice' })
      else {
        ids.add(result.entry.id)
        entries.push(result.entry)
      }
    } else refused.push(result)
  }
  return { entries, refused }
}

/**
 * Entries that match words typed from a screen. An entry matches when one of its search words appears in the typed
 * text, or when a word of at least four letters from the text is in its title, its screen words or its search words.
 */
export function findEntries(entries: PatchEntry[], typed: string): PatchEntry[] {
  const query = typed.toLowerCase().replace(/\s+/g, ' ').trim()
  if (query.length === 0) return []
  const queryWords = query.split(/[^a-z0-9']+/).filter((w) => w.length >= 4)
  return entries.filter((e) => {
    const haystack = [e.title, e.seen, ...e.words].join(' ').toLowerCase()
    if (e.words.some((w) => query.includes(w.toLowerCase()))) return true
    return queryWords.some((w) => haystack.includes(w))
  })
}
