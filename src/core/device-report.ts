/**
 * The "Tell the project about this handheld" report. Pure functions: no Electron, no files.
 * The app only builds the text and the link. Nothing is sent: the person submits the form on GitHub.
 */
import type { CardReport, DtbFile, DtbProblem } from './types'
import { systemNameLine } from './system-name'

/** The fixed project address for the report form. Only the main process may open it. */
export const DEVICE_FORM_BASE = 'https://github.com/go2max/rk3326-studio/issues/new'
export const DEVICE_FORM_TEMPLATE = 'device-report.yml'
/** Longest link the app builds. Longer ones can fail in a browser, so some answers go to the clipboard instead. */
export const MAX_FORM_URL = 7000
/** Longest text the window may send for one field. */
export const MAX_FIELD_TEXT = 3000

/** The form's field ids (see .github/ISSUE_TEMPLATE/device-report.yml), plus the issue title. */
export const FORM_FIELDS = [
  'title',
  'screen_status',
  'sound_status',
  'seller',
  'board_marking',
  'dtb_files',
  'dtb_sha256',
  'extra'
] as const
export type FormField = (typeof FORM_FIELDS)[number]
export type DeviceFields = Record<FormField, string>

/** Text the app adds from the card: anything outside this set becomes "?". Colons, slashes and backslashes are never kept. */
const UNSAFE = /[^A-Za-z0-9 ._()+,'-]/g
const MIN_PRIVATE_WORD = 3

const PROBLEM_TEXT: Record<DtbProblem, string> = {
  unreadable: 'could not be read',
  'too-large': 'too large to read',
  empty: 'empty',
  'not-a-device-tree': 'not a hardware file',
  'cut-off': 'cut off'
}

/** Whether the report prompt shows. Only for an unknown hardware file on a real card that holds a system. */
export function needsDeviceReport(report: CardReport): boolean {
  return !report.isSample && report.layout !== 'games-only' && report.screen.status === 'unknown' && report.dtbs.length > 0
}

export function safeText(text: string): string {
  return text.replace(UNSAFE, '?')
}

/** Removes the computer's own names from text the app added. Words shorter than 3 letters are left alone. */
export function scrubPrivate(text: string, privateWords: string[]): string {
  let out = safeText(text)
  for (const word of privateWords) {
    const safeWord = safeText(word.trim())
    if (safeWord.length < MIN_PRIVATE_WORD) continue
    out = out.replace(new RegExp(safeWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[removed]')
  }
  return out
}

/** The computer's user name, host name and the last folder of its home folder: the words to keep out of reports. */
export function privateWordsFrom(info: { username: string; hostname: string; home: string }): string[] {
  const homeParts = info.home.split(/[\\/]/).filter((part) => part.length > 0)
  const last = homeParts.length > 0 ? homeParts[homeParts.length - 1]! : ''
  return [info.username, info.hostname, last].filter((word) => word.length >= MIN_PRIVATE_WORD)
}

function fileNote(file: DtbFile): string {
  if (file.readable) return ''
  return `, ${PROBLEM_TEXT[file.problem ?? 'unreadable']}`
}

/**
 * The first draft of the report, from the card report. Fields the app adds are scrubbed. The answers
 * (seller, board, screen, sound) start empty: they are the person's to type.
 */
export function draftDeviceReport(input: {
  report: Pick<CardReport, 'dtbs' | 'systemName'>
  appVersion: string
  privateWords: string[]
}): DeviceFields {
  const scrub = (text: string) => scrubPrivate(text, input.privateWords)
  const dtbs = input.report.dtbs
  const files = dtbs.map((d) => `${scrub(d.name)}, ${d.size} bytes${fileNote(d)}${d.active ? ', in use' : ''}`)
  const hashes = dtbs.map((d) => `${scrub(d.name)}: ${d.sha256 || 'could not be read'}`)

  const screens = dtbs.map((d) => `${scrub(d.name)}: ${d.screenKey ?? (d.readable ? 'no screen match' : 'not known')}`)
  const names = dtbs.map((d) => {
    const model = d.model ? scrub(d.model) : 'none'
    const compatible = d.compatible.length > 0 ? d.compatible.map(scrub).join(', ') : 'none'
    return `${scrub(d.name)}: model ${model}; names ${compatible}`
  })

  const sys = input.report.systemName
  const named = sys && ['certain', 'most-likely', 'cant-tell'].includes(sys.status) ? systemNameLine(sys) : null
  const first = dtbs[0] ? scrub(dtbs[0].name) : 'no hardware file'

  const extra = [
    'Screen fingerprint:',
    ...indent(screens),
    'Names inside the file:',
    ...indent(names),
    `System found: ${named ? scrub(named) : 'unknown'}`,
    `App version: ${safeText(input.appVersion)}`
  ].join('\n')

  return {
    title: `Device report: ${first}`.slice(0, 120),
    screen_status: '',
    sound_status: '',
    seller: '',
    board_marking: '',
    dtb_files: files.join('\n'),
    dtb_sha256: hashes.join('\n'),
    extra
  }
}

function indent(lines: string[]): string[] {
  return lines.length === 0 ? ['  none'] : lines.map((line) => `  ${line}`)
}

/** The whole report as text, for Copy. Empty answers are left out. */
export function reportAsText(fields: DeviceFields): string {
  const section = (label: string, value: string) => (value.trim() === '' ? [] : [`${label}`, value.trimEnd(), ''])
  const lines = [
    'RK3326 Studio device report',
    '',
    ...section('Hardware files, sizes:', fields.dtb_files),
    ...section('SHA-256:', fields.dtb_sha256),
    ...section('Details the app found:', fields.extra),
    ...section('Seller:', fields.seller),
    ...section('Name printed on the board:', fields.board_marking),
    ...section('Does the screen work?', fields.screen_status),
    ...section('Does the speaker work?', fields.sound_status)
  ]
  return lines.join('\n').trimEnd() + '\n'
}

/** Builds the form link from the fields given. Empty fields are left out. Only DEVICE_FORM_BASE is ever used. */
export function formUrl(fields: Partial<DeviceFields>): string {
  const params = [`template=${DEVICE_FORM_TEMPLATE}`]
  for (const key of FORM_FIELDS) {
    const value = fields[key]
    if (value) params.push(`${key}=${encodeURIComponent(value)}`)
  }
  return `${DEVICE_FORM_BASE}?${params.join('&')}`
}

/**
 * Which answers fit in the link. Short answers are taken first. Any answer that would make the link too long
 * is not put in the link: the window copies it to the clipboard with the rest of the report.
 */
export function chooseFormFields(fields: DeviceFields): { inUrl: FormField[]; leftOut: FormField[] } {
  const inUrl: FormField[] = []
  const leftOut: FormField[] = []
  for (const key of FORM_FIELDS) {
    if (!fields[key]) continue
    const trial = pick(fields, [...inUrl, key])
    if (formUrl(trial).length <= MAX_FORM_URL) inUrl.push(key)
    else leftOut.push(key)
  }
  return { inUrl, leftOut }
}

export function pick(fields: Partial<DeviceFields>, keys: FormField[]): Partial<DeviceFields> {
  const out: Partial<DeviceFields> = {}
  for (const key of keys) out[key] = fields[key] ?? ''
  return out
}

/** The answers the form's two dropdowns offer. An empty string means the person did not answer. */
export const YES_NO_CHOICES = ['Yes', 'No', "I don't know"] as const

/**
 * Copies text with the given writer (the clipboard, in the window). Returns false when the writer refuses. Never throws.
 */
export async function copyText(text: string, write: (text: string) => Promise<void>): Promise<boolean> {
  try {
    await write(text)
    return true
  } catch {
    return false
  }
}

/** The one calm sentence shown when the browser did not open. It says where the report is, and never that anything was sent. */
export function browserFallbackNote(copied: boolean): string {
  return copied
    ? "Your browser didn't open, so the report is on the clipboard: paste it into the GitHub form yourself."
    : "Your browser didn't open, and the report couldn't be copied: select the text above and copy it yourself."
}
