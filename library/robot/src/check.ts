import { createHash } from 'node:crypto'
import { buildZip, readZip } from '../../../src/core/share-zip'
import { parseShareDoc, programProblem, SAVE_PREFIX, SHARE_JSON, SHARE_LIMITS, type ShareDoc } from '../../../src/core/share-format'
import { saveKindOf } from '../../../src/core/saves'
import { nameProblem } from '../../../src/core/archives'
import { readConsoleTable, type ConsoleInfo } from '../../../src/core/consoles'
import rawConsoles from '../../../data/consoles.json'
import sizeRulesRaw from './size-rules.json'

/*
 * The library checker's rules. Pure: no disk, no network. main.ts gives it the files and the network.
 * Everything a stranger wrote is data. It is never put in a reply, a path or a command. Replies come from the
 * fixed sentences in REASONS.
 */

export type Code =
  | 'form' | 'attachment' | 'download' | 'zip' | 'shape' | 'json' | 'names' | 'mismatch' | 'checksum'
  | 'kind' | 'save-state' | 'psp' | 'game' | 'archive' | 'program' | 'bios' | 'console' | 'no-sizes'
  | 'size' | 'notsave' | 'link' | 'limit-person' | 'limit-day' | 'limit-total' | 'age' | 'paused'
  | 'removed' | 'flagged' | 'consent'
  | 'game-file' | 'game-size' | 'title' | 'players' | 'statements' | 'licence' | 'owner' | 'source' | 'blocked'
  | 'listed' | 'mark' | 'own' | 'not-maker'

/** The only sentences a reply may use. Nothing a person submitted is ever copied into them. */
export const REASONS: Record<Code, string> = {
  form: 'The form was not filled in correctly.',
  attachment: 'Please attach exactly one file, using the link GitHub gives for it.',
  download: 'The file could not be downloaded, or it is too big.',
  zip: 'The file could not be opened as a shared save.',
  shape: 'The file does not hold one shared save in the right layout.',
  json: 'The details in the file were not accepted.',
  names: 'A file name inside the save is not allowed.',
  mismatch: "The save's files do not match its list.",
  checksum: 'A file does not match its checksum or size.',
  kind: 'This kind of save is not accepted yet.',
  'save-state': 'Save states are not accepted.',
  psp: 'PSP saves are not accepted yet.',
  game: 'A game file was found, so the share was refused.',
  archive: 'An archive was found inside the share, so the share was refused.',
  program: 'A file looks like a program, so the share was refused.',
  bios: 'A file looks like a BIOS file, so the share was refused.',
  console: 'This console is not accepted yet.',
  'no-sizes': 'No size list is known for this console yet, so it was refused.',
  size: 'A file size is not one this console uses for saves.',
  notsave: 'A file in the share is not a save file.',
  link: 'The text has a link or markup, which is not accepted.',
  'limit-person': "You have reached today's limit. Please try again tomorrow.",
  'limit-day': 'The library has reached today\'s limit. Please try again tomorrow.',
  'limit-total': 'The library has reached today\'s limit. Please try again tomorrow.',
  age: 'Your GitHub account is too new to share yet.',
  paused: 'Publishing is paused right now.',
  removed: 'This file was removed from the library before, so it was refused.',
  flagged: 'The malware check flagged this file, so it was refused.',
  consent: 'The malware check needs your consent for a new file. Please submit again with the box ticked.',
  'game-file': 'The game file is not a valid game for this console, so it was refused.',
  'game-size': 'The game file is too small or too big for this console, so it was refused.',
  title: 'The game title is not right. Use plain text, up to 200 letters, with no links.',
  players: 'The number of players must be a whole number from 1 to 16.',
  statements: 'Please tick every statement on the form.',
  licence: 'The source repository does not have the licence you chose, or it is not public.',
  owner: 'The source repository must belong to the account that sends the form.',
  source: 'The source repository could not be found, so the game was refused.',
  blocked: 'This game is on the list of known commercial games, so it was refused.',
  listed: 'This exact file is already in the library, so nothing was added.',
  mark: 'The form was not filled in correctly, so nothing was counted.',
  own: 'The maker of a game cannot mark it, so nothing was counted.',
  'not-maker': 'Only the maker of this game can take it down, so nothing was changed.'
}

export const LATER_TEXT = 'The check could not finish yet. A maintainer will look at it again.'
export const THANKS_TEXT = 'Thank you. This exact file is already in the library, so nothing was added.'
export const PUBLISHED_TEXT = 'Thank you. Your save has been added to the library.'
export const STOPPED_TEXT = 'The check has stopped after several tries. A maintainer will look at it.'

/* ---------- Settings and the size list ---------- */

export interface Config {
  publishing: boolean
  maxPerRun: number
  maxTries: number
  retryHours: number
  minAccountDays: number
  sharesPerPersonPerDay: number
  sharesPerDay: number
  vtPerDay: number
  vtPerMinute: number
  minEngines: number
  vtPollSeconds: number
  vtMaxPolls: number
}

export interface SizeRule {
  source: string
  sourceSays: string
  kinds: Record<string, { extensions: string[]; sizes: number[] }>
}
export const SIZE_RULES: Record<string, SizeRule> = (sizeRulesRaw as { consoles: Record<string, SizeRule> }).consoles

/** Name-to-folder table from data/consoles.json, read the same way the app reads it. */
export const CONSOLES: Map<string, ConsoleInfo> = readConsoleTable(rawConsoles as Record<string, unknown>)

/** Every game file ending the app knows about. A save with one of these is refused as a game. */
const GAME_ENDINGS: ReadonlySet<string> = new Set(
  [...CONSOLES.values()].flatMap((c) => c.extensions).concat(['.gb', '.gbc', '.gba', '.nes', '.sfc', '.smc', '.iso', '.chd', '.cue', '.img'])
)

export function consoleByName(name: string): ConsoleInfo | null {
  const wanted = name.trim().toLowerCase()
  for (const info of CONSOLES.values()) if (info.name.toLowerCase() === wanted) return info
  return null
}

/* ---------- The issue form, read as plain data ---------- */

export interface Form {
  console: string
  title: string
  emulator: string
  progress: string
  file: string
  consentVirusTotal: boolean
  consentNames: boolean
}

/** Reads "### Heading" sections. Values are only trimmed text. Nothing in them is run or interpreted. */
export function parseForm(body: string): { ok: true; form: Form } | { ok: false; code: Code } {
  const sections = new Map<string, string>()
  const parts = body.split(/^### +(.+?)\s*$/m)
  for (let i = 1; i + 1 < parts.length; i += 2) sections.set(parts[i]!.trim().toLowerCase(), parts[i + 1]!.trim())
  const value = (name: string): string => {
    const v = sections.get(name) ?? ''
    return v === '_No response_' ? '' : v
  }
  const checked = (name: string): boolean => /^- \[[xX]\]/m.test(value(name))
  const form: Form = {
    console: value('console'),
    title: value('game title'),
    emulator: value('emulator'),
    progress: value('progress'),
    file: value('save file'),
    consentVirusTotal: checked('malware check'),
    consentNames: checked('names')
  }
  if (!form.console || !form.title || !form.progress || !form.consentNames) return { ok: false, code: 'form' }
  return { ok: true, form }
}

const ATTACHMENT = /^https:\/\/github\.com\/user-attachments\/(assets|files)\/[A-Za-z0-9-]+(\/[A-Za-z0-9._-]{1,120})?$/

/** Exactly one link, and it must be one of GitHub's own attachment addresses. */
export function attachmentUrl(fileField: string): { ok: true; url: string } | { ok: false; code: Code } {
  const links = fileField.match(/https?:\/\/[^\s)\]>"'`]+/g) ?? []
  if (links.length !== 1) return { ok: false, code: 'attachment' }
  const url = links[0]!
  if (url.length > 300 || !ATTACHMENT.test(url)) return { ok: false, code: 'attachment' }
  return { ok: true, url }
}

/* ---------- Downloading, with one redirect at most ---------- */

const REDIRECT_HOSTS = ['github.com', 'objects.githubusercontent.com']

export async function downloadAttachment(url: string, fetchFn: typeof fetch): Promise<{ ok: true; data: Buffer } | { ok: false; code: Code }> {
  let current = url
  for (let hop = 0; hop < 2; hop++) {
    const res = await fetchFn(current, { redirect: 'manual', signal: AbortSignal.timeout(60_000) })
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location') ?? ''
      let host = ''
      try {
        const parsed = new URL(next, current)
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return { ok: false, code: 'download' }
        host = parsed.hostname
        current = parsed.href
      } catch {
        return { ok: false, code: 'download' }
      }
      if (!REDIRECT_HOSTS.includes(host)) return { ok: false, code: 'download' }
      continue
    }
    if (res.status !== 200 || !res.body) return { ok: false, code: 'download' }
    const declared = Number(res.headers.get('content-length') ?? '0')
    if (declared > SHARE_LIMITS.zipBytes) return { ok: false, code: 'download' }
    const chunks: Buffer[] = []
    let total = 0
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      total += chunk.length
      if (total > SHARE_LIMITS.zipBytes) return { ok: false, code: 'download' }
      chunks.push(Buffer.from(chunk))
    }
    return { ok: true, data: Buffer.concat(chunks) }
  }
  return { ok: false, code: 'download' }
}

/* ---------- The share file ---------- */

const ARCHIVE_MAGIC = [Buffer.from('PK\u0003\u0004', 'latin1'), Buffer.from('7z\u00bc\u00af\u0027\u001c', 'latin1'), Buffer.from('Rar!', 'latin1'), Buffer.from([0x1f, 0x8b])]
const BIOS_NAME = /bios|boot[0-9]?\.(rom|bin)$/i
const LINK_OR_MARKUP = /https?:\/\/|www\.|\]\(|<\s*[a-z/!?]/i

export interface CheckedShare {
  doc: ShareDoc
  files: Map<string, Buffer>
  sha256: string
}

/** Opens the zip and checks its layout, the share file and every save file's bytes. */
export function readShare(zip: Buffer): { ok: true; share: CheckedShare } | { ok: false; code: Code } {
  const read = readZip(zip, {
    maxFileBytes: SHARE_LIMITS.unpackedBytes,
    maxTotalBytes: SHARE_LIMITS.unpackedBytes,
    maxEntries: SHARE_LIMITS.entries,
    maxZipBytes: SHARE_LIMITS.zipBytes
  })
  if (!read.ok) return { ok: false, code: 'zip' }
  const meta = read.entries.filter((e) => e.name === SHARE_JSON)
  if (meta.length !== 1) return { ok: false, code: 'shape' }
  // A PSP save is refused for what it is, before its files are looked at. Its DATA.BIN is not a game.
  const early = parseShareDoc(meta[0]!.data.toString('utf8'))
  if (early.ok && early.doc.save.kind === 'psp-save') return { ok: false, code: 'psp' }
  // Files that must never be saves are named before the share file is read, so the reason is the real one.
  for (const entry of read.entries) {
    if (entry.name === SHARE_JSON) continue
    const rel = entry.name.startsWith(SAVE_PREFIX) ? entry.name.slice(SAVE_PREFIX.length) : entry.name
    if (BIOS_NAME.test(rel)) return { ok: false, code: 'bios' }
    if (ARCHIVE_MAGIC.some((m) => entry.data.subarray(0, m.length).equals(m))) return { ok: false, code: 'archive' }
    if (GAME_ENDINGS.has(lowerEnding(rel.toLowerCase()))) return { ok: false, code: 'game' }
    if (programProblem(rel, entry.data)) return { ok: false, code: 'program' }
  }
  const parsed = parseShareDoc(meta[0]!.data.toString('utf8'))
  if (!parsed.ok) return { ok: false, code: 'json' }
  const doc = parsed.doc
  const files = new Map<string, Buffer>()
  for (const entry of read.entries) {
    if (entry.name === SHARE_JSON) continue
    if (!entry.name.startsWith(SAVE_PREFIX)) return { ok: false, code: 'shape' }
    const rel = entry.name.slice(SAVE_PREFIX.length)
    if (rel.includes('\\') || nameProblem(rel) !== null) return { ok: false, code: 'names' }
    files.set(rel, entry.data)
  }
  if (files.size !== doc.save.files.length) return { ok: false, code: 'mismatch' }
  for (const f of doc.save.files) {
    const data = files.get(f.rel)
    if (!data) return { ok: false, code: 'mismatch' }
    if (data.length !== f.bytes || sha256(data) !== f.sha256) return { ok: false, code: 'checksum' }
  }
  return { ok: true, share: { doc, files, sha256: sha256(zip) } }
}

export function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

/** Every rule that decides whether the save may be listed. Returns the first reason, or null. */
export function saveProblem(share: CheckedShare, console: ConsoleInfo | null): Code | null {
  const { doc, files } = share
  if (doc.save.kind === 'save-state') return 'save-state'
  if (doc.save.kind === 'psp-save') return 'psp'
  if (doc.save.kind !== 'in-game' && doc.save.kind !== 'memory-card') return 'kind'
  if (!console) return 'console'
  const rule = SIZE_RULES[console.folder]
  if (!rule || !rule.source) return 'no-sizes'
  const kind = rule.kinds[doc.save.kind]
  if (!kind) return 'kind'
  for (const [rel, data] of files) {
    const lower = rel.toLowerCase()
    if (BIOS_NAME.test(rel)) return 'bios'
    if (ARCHIVE_MAGIC.some((m) => data.subarray(0, m.length).equals(m))) return 'archive'
    if (GAME_ENDINGS.has(lowerEnding(lower))) return 'game'
    const program = programProblem(rel, data)
    if (program) return 'program'
    const kindOfFile = saveKindOf(rel)
    if (kindOfFile === null) return 'notsave'
    if (kindOfFile === 'save-state') return 'save-state'
    if (kindOfFile !== doc.save.kind) return 'notsave'
    if (!kind.extensions.some((ext) => lower.endsWith(ext))) return 'size'
    if (!kind.sizes.includes(data.length)) return 'size'
  }
  return textProblem(doc)
}

function lowerEnding(lower: string): string {
  const dot = lower.lastIndexOf('.')
  return dot < 0 ? '' : lower.slice(dot)
}

/** Links and markup are refused in every text field, notes included. */
export function textProblem(doc: ShareDoc): Code | null {
  const texts: string[] = [doc.console, doc.game.title, doc.details.emulator ?? '', doc.details.progress ?? '', doc.details.timePlayed ?? '']
  for (const note of doc.notes) texts.push(note.nick, note.text)
  return texts.some((t) => LINK_OR_MARKUP.test(t)) ? 'link' : null
}

/* ---------- Limits ---------- */

export interface Ledger {
  day: string
  total: number
  byPerson: Record<string, number>
  vtDay: string
  vtToday: number
}

export function emptyLedger(): Ledger {
  return { day: '', total: 0, byPerson: {}, vtDay: '', vtToday: 0 }
}

/** Resets the day's counts when the UTC day changes. */
export function freshLedger(ledger: Ledger, day: string): Ledger {
  return ledger.day === day ? ledger : { ...emptyLedger(), day, vtDay: ledger.vtDay === day ? ledger.vtDay : '', vtToday: ledger.vtDay === day ? ledger.vtToday : 0 }
}

/* ---------- VirusTotal ---------- */

export interface Stats {
  malicious: number
  suspicious: number
  harmless: number
  undetected: number
  timeout?: number
  'type-unsupported'?: number
  failure?: number
  'confirmed-timeout'?: number
}

/**
 * Clean means finished, enough engines answered, and none said malicious or suspicious. Anything unfinished or
 * unclear is "later": the share waits and is never published.
 */
export function verdict(stats: Stats | null, finished: boolean, minEngines: number): 'clean' | 'flagged' | 'later' {
  if (!stats || !finished) return 'later'
  const counts = [stats.malicious, stats.suspicious, stats.harmless, stats.undetected]
  if (counts.some((n) => typeof n !== 'number' || !Number.isFinite(n) || n < 0)) return 'later'
  if (stats.malicious > 0 || stats.suspicious > 0) return 'flagged'
  if (stats.harmless + stats.undetected < minEngines) return 'later'
  return 'clean'
}

/* ---------- Limits, in the order they apply ---------- */

/** Checked before any count. A paused library or a new account is never counted. */
export function gateProblem(login: string, accountCreated: Date | null, now: Date, config: Config): Code | 'later' | null {
  if (!config.publishing) return 'later'
  if (!accountCreated) return 'later'
  const ageDays = (now.getTime() - accountCreated.getTime()) / 86_400_000
  if (!(ageDays >= config.minAccountDays)) return 'age'
  return null
}

/** The person's attempts today, checked before counting this one. */
export function personProblem(ledger: Ledger, login: string, config: Config): Code | null {
  return (ledger.byPerson[login] ?? 0) >= config.sharesPerPersonPerDay ? 'limit-person' : null
}

/** The library's total for today, checked before a share that passed the file check is counted. */
export function libraryProblem(ledger: Ledger, config: Config): Code | null {
  return ledger.total >= config.sharesPerDay ? 'limit-total' : null
}

/* ---------- Identity of a save, and the rebuilt zip ---------- */

/**
 * The save's identity: the console folder plus the sorted SHA-256s of its save files. File names and notes are not
 * part of it, so the same save with another note or another name is the same save.
 */
export function saveIdentity(folder: string, files: { sha256: string }[]): string {
  const sorted = files.map((f) => f.sha256).sort()
  return createHash('sha256').update(folder + '\n' + sorted.join('\n')).digest('hex')
}

/** The share file as it will be published: only the checked fields, in a fixed order. */
export function canonicalShareJson(doc: ShareDoc): string {
  const details: Record<string, unknown> = {}
  for (const k of ['date', 'emulator', 'timePlayed', 'progress', 'tags'] as const) if (doc.details[k] !== undefined) details[k] = doc.details[k]
  const save: Record<string, unknown> = { kind: doc.save.kind }
  if (doc.save.kind === 'psp-save') save.folder = doc.save.folder
  else save.stem = doc.save.stem
  save.files = [...doc.save.files].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0)).map((f) => ({ rel: f.rel, bytes: f.bytes, sha256: f.sha256 }))
  return JSON.stringify({
    format: doc.format,
    kind: doc.kind,
    made: doc.made,
    console: doc.console,
    game: { title: doc.game.title, bytes: doc.game.bytes, sha256: doc.game.sha256 },
    save,
    details,
    notes: doc.notes.map((n) => ({ nick: n.nick, date: n.date, text: n.text }))
  })
}

/** The zip to publish and to send to VirusTotal: rebuilt from the checked entries only, always the same bytes. */
export function rebuildZip(share: CheckedShare): Buffer {
  const entries = [...share.files.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  return buildZip([
    { name: SHARE_JSON, data: Buffer.from(canonicalShareJson(share.doc), 'utf8') },
    ...entries.map(([rel, data]) => ({ name: SAVE_PREFIX + rel, data }))
  ])
}

/* ---------- The listed item ---------- */

/** Text typed in the form is only used when the file has none. It gets the same plain-text rules. */
export function formTextProblem(form: Form): Code | null {
  const limits: [string, number][] = [[form.title, 200], [form.emulator, 80], [form.progress, 200]]
  for (const [text, max] of limits) {
    if (Array.from(text).length > max) return 'form'
    if (/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(text)) return 'form'
    if (LINK_OR_MARKUP.test(text)) return 'link'
  }
  return null
}

export interface Item {
  id: string
  console: string
  game: string
  emulator: string
  progress: string
  bytes: number
  sha256: string
  save: string
  date: string
  path: string
}

/** The date is the day the robot listed the save, not the date inside the file. */
export function itemFor(share: CheckedShare, form: Form, consoleInfo: ConsoleInfo, publish: Buffer, now: Date): Item {
  const sha = sha256(publish)
  return {
    id: sha.slice(0, 16),
    console: consoleInfo.folder,
    game: share.doc.game.title,
    emulator: share.doc.details.emulator ?? form.emulator,
    progress: share.doc.details.progress ?? form.progress,
    bytes: publish.length,
    sha256: sha,
    save: saveIdentity(consoleInfo.folder, share.doc.save.files),
    date: now.toISOString().slice(0, 10),
    path: `files/${sha}.zip`
  }
}

/** Adds the item unless its save is already listed. Keeps the list sorted by id, so diffs stay small. */
export function finishPublish(index: { format: number; items: Item[] }, item: Item): { ok: true; index: { format: number; items: Item[] } } | { ok: false } {
  if (index.items.some((i) => i.save === item.save)) return { ok: false }
  const items = [...index.items, item].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return { ok: true, index: { format: 1, items } }
}
