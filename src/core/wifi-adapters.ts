/**
 * Which USB Wi-Fi adapters a handheld's system has a driver for, from data/wifi-adapters.json.
 * Everything here works offline. Nothing here reads the card or the computer's USB devices.
 * A driver in the list does not prove that one adapter works. The answer always says so.
 */
import rawData from '../../data/wifi-adapters.json'

export type AdapterResult = 'listed' | 'not-found'

export interface AdapterSource {
  /** "system": read from a handheld system itself. "driver": a general driver's own list, not a handheld system. */
  kind: 'system' | 'driver'
  /** For a driver: the source of a handheld system that names this driver as supported. */
  namedBy?: string
  /** The system the claim is for, such as "dArkOSen-R36 (R36S family)". */
  system: string
  /** The firmware the claim was read from, with its version or date. */
  firmware: string
  title: string
  url: string
  /** ISO date (YYYY-MM-DD) of the source, or the date it was read. */
  date: string
  /** What the source says, in plain words. */
  claim: string
}

export interface AdapterEntry {
  /** Lower-case vendor:product pair, such as "0bda:8179". */
  id: string
  /** The product name from the driver table, or "" when the table gives none. */
  name: string
  /** The chip name exactly as the driver names it. */
  chipset: string
  /** The driver's name, such as "8188eu". */
  driver: string
  /** Key into sources. */
  source: string
  result: AdapterResult
}

export interface AdapterData {
  format: 1
  /** ISO date (YYYY-MM-DD) this file was last checked. */
  checked: string
  sources: Record<string, AdapterSource>
  adapters: AdapterEntry[]
}

/** One line of an answer: an entry joined with its source. */
export interface AdapterRow {
  id: string
  name: string
  chipset: string
  driver: string
  result: AdapterResult
  kind: AdapterSource['kind']
  /** For a driver's own list: the handheld system that names the driver, and when it was read. */
  namedBy: { system: string; date: string; claim: string; url: string } | null
  system: string
  firmware: string
  sourceTitle: string
  sourceUrl: string
  sourceDate: string
  claim: string
}

export interface AdapterLookup {
  /** The USB ID the person typed, when they typed one. */
  usbId: string | null
  rows: AdapterRow[]
  /** True when the search found more rows than the window shows. */
  truncated: boolean
}

const MAX_QUERY = 80
const MAX_ROWS = 50
const MIN_TEXT = 2
const ID_PATTERN = /^[0-9a-f]{4}:[0-9a-f]{4}$/
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const SOURCE_KEYS = ['kind', 'namedBy', 'system', 'firmware', 'title', 'url', 'date', 'claim']
const ENTRY_KEYS = ['id', 'name', 'chipset', 'driver', 'source', 'result']
const TOP_KEYS = ['format', 'checked', 'sources', 'adapters']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isRealDate(text: unknown): boolean {
  if (typeof text !== 'string' || !DATE_PATTERN.test(text)) return false
  const parsed = new Date(`${text}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text
}

function textWithin(value: unknown, max: number, { allowEmpty = false } = {}): boolean {
  return typeof value === 'string' && value.trim() === value && (allowEmpty || value.length > 0) && value.length <= max
}

/**
 * Every mistake in a data file, as a plain sentence. An empty list means the file is fine.
 * The test runs this on the real file, so a bad edit fails before it is merged.
 */
export function checkAdapterData(data: unknown): string[] {
  const problems: string[] = []
  if (!isRecord(data)) return ['The file must hold one object.']
  for (const key of Object.keys(data)) {
    if (!TOP_KEYS.includes(key)) problems.push(`Unknown top-level field "${key}".`)
  }
  if (data.format !== 1) problems.push('"format" must be 1.')
  if (!isRealDate(data.checked)) problems.push('"checked" must be a date such as 2026-12-27.')
  if (!isRecord(data.sources)) {
    problems.push('"sources" must be an object.')
    return problems
  }
  const sourceNames = new Set(Object.keys(data.sources))
  for (const [name, raw] of Object.entries(data.sources)) {
    const where = `Source "${name}"`
    if (!/^[a-z0-9-]+$/.test(name)) problems.push(`${where}: the name may use only lower-case letters, digits and hyphens.`)
    if (!isRecord(raw)) {
      problems.push(`${where} must be an object.`)
      continue
    }
    for (const key of Object.keys(raw)) {
      if (!SOURCE_KEYS.includes(key)) problems.push(`${where}: unknown field "${key}".`)
    }
    if (raw.kind !== 'system' && raw.kind !== 'driver') problems.push(`${where}: "kind" must be "system" or "driver".`)
    if (raw.namedBy !== undefined) {
      const named = typeof raw.namedBy === 'string' ? data.sources[raw.namedBy] : undefined
      if (raw.kind !== 'driver' || !isRecord(named) || named.kind !== 'system') {
        problems.push(`${where}: "namedBy" is only for a driver, and must name a source whose kind is "system".`)
      }
    }
    if (!textWithin(raw.system, 80)) problems.push(`${where}: "system" is missing or too long.`)
    if (!textWithin(raw.firmware, 160)) problems.push(`${where}: "firmware" is missing or too long.`)
    if (!textWithin(raw.title, 200)) problems.push(`${where}: "title" is missing or too long.`)
    if (typeof raw.url !== 'string' || !raw.url.startsWith('https://') || raw.url.length > 300) {
      problems.push(`${where}: "url" must be an https link.`)
    }
    if (!isRealDate(raw.date)) problems.push(`${where}: "date" must be a real date such as 2026-11-14.`)
    if (!textWithin(raw.claim, 300)) problems.push(`${where}: "claim" is missing or too long.`)
  }
  if (!Array.isArray(data.adapters)) {
    problems.push('"adapters" must be a list.')
    return problems
  }
  const seen = new Set<string>()
  data.adapters.forEach((raw, index) => {
    const where = `Entry ${index + 1}`
    if (!isRecord(raw)) {
      problems.push(`${where} must be an object.`)
      return
    }
    for (const key of Object.keys(raw)) {
      if (!ENTRY_KEYS.includes(key)) problems.push(`${where}: unknown field "${key}".`)
    }
    const id = raw.id
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
      problems.push(`${where}: "id" must be a USB ID in lower case, such as 0bda:8179.`)
    }
    if (typeof raw.name !== 'string' || raw.name.trim() !== raw.name || raw.name.length > 120) {
      problems.push(`${where}: "name" must be text of up to 120 characters, or "".`)
    }
    if (!textWithin(raw.chipset, 40)) problems.push(`${where}: "chipset" is missing or too long.`)
    if (!textWithin(raw.driver, 40)) problems.push(`${where}: "driver" is missing or too long.`)
    if (typeof raw.source !== 'string' || !sourceNames.has(raw.source)) {
      problems.push(`${where}: "source" must name a source listed under "sources".`)
    }
    if (raw.result !== 'listed' && raw.result !== 'not-found') {
      problems.push(`${where}: "result" must be "listed" or "not-found".`)
    }
    const key = `${String(id)}|${String(raw.source)}`
    if (seen.has(key)) problems.push(`${where}: this ID already has an entry from the same source.`)
    seen.add(key)
  })
  return problems
}

const data = rawData as unknown as AdapterData
/** Empty when the bundled file is sound. The test keeps it that way. */
const PROBLEMS = checkAdapterData(rawData)

function rowFor(entry: AdapterEntry): AdapterRow | null {
  const source = data.sources[entry.source]
  if (!source) return null
  const named = source.namedBy ? data.sources[source.namedBy] : undefined
  return {
    id: entry.id,
    name: entry.name,
    chipset: entry.chipset,
    driver: entry.driver,
    result: entry.result,
    kind: source.kind,
    namedBy: named ? { system: named.system, date: named.date, claim: named.claim, url: named.url } : null,
    system: source.system,
    firmware: source.firmware,
    sourceTitle: source.title,
    sourceUrl: source.url,
    sourceDate: source.date,
    claim: source.claim
  }
}

/** Reads a USB ID from what a person pastes: "0bda:8179", "0x0BDA 0x8179", "VID_0BDA&PID_8179", or macOS' "Vendor ID / Product ID" lines. */
export function parseUsbId(text: string): string | null {
  const clean = text.trim().slice(0, MAX_QUERY).toLowerCase()
  const labelled = /(?:vid|vendor\s*id)[^0-9a-f]*(?:0x)?([0-9a-f]{4})[\s\S]*?(?:pid|product\s*id)[^0-9a-f]*(?:0x)?([0-9a-f]{4})/.exec(clean)
  const plain = /^(?:0x)?([0-9a-f]{4})\s*[:\s,/-]\s*(?:0x)?([0-9a-f]{4})$/.exec(clean)
  const lsusb = /\bid\s+([0-9a-f]{4}):([0-9a-f]{4})\b/.exec(clean)
  const match = labelled ?? plain ?? lsusb
  return match ? `${match[1]}:${match[2]}` : null
}

/** Looks up a typed USB ID or name. Unknown is an empty list, never "not supported". */
export function lookupAdapters(query: unknown): AdapterLookup {
  const empty: AdapterLookup = { usbId: null, rows: [], truncated: false }
  if (typeof query !== 'string' || PROBLEMS.length > 0) return empty
  const text = query.trim().slice(0, MAX_QUERY)
  if (!text) return empty
  const usbId = parseUsbId(text)
  if (usbId) {
    const rows = data.adapters
      .filter((entry) => entry.id === usbId)
      .map(rowFor)
      .filter((row): row is AdapterRow => row !== null)
    return { usbId, rows, truncated: false }
  }
  const needle = text.toLowerCase()
  if (needle.length < MIN_TEXT) return empty
  const matches = data.adapters.filter((entry) =>
    [entry.name, entry.chipset, entry.driver, entry.id].some((field) => field.toLowerCase().includes(needle))
  )
  const rows = matches
    .slice(0, MAX_ROWS)
    .map(rowFor)
    .filter((row): row is AdapterRow => row !== null)
  return { usbId: null, rows, truncated: matches.length > MAX_ROWS }
}

export const ADAPTER_DATA_DATE = data.checked
