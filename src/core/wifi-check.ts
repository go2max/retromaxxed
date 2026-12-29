/**
 * Whether the handheld has Wi-Fi, as its own start wrote it to the card (rk3326-studio/wifi-check.txt).
 * The file is untrusted: it is read as text, checked line by line, and anything odd counts as "couldn't read it".
 * A card alone cannot answer this: the Wi-Fi is in the handheld. So an answer is only as new as the card's last start.
 */

export const WIFI_CHECK_FILE = 'wifi-check.txt'
export const MAX_WIFI_CHECK_BYTES = 512

export type HandheldWifi = 'built-in' | 'adapter' | 'none' | 'unknown'

export interface WifiCheckFile {
  state: HandheldWifi
  /** ISO 8601 UTC, the time of the start that wrote the file. */
  time: string
  /** The model name the system reports, cleaned to letters, digits and a few marks. May be "". */
  model: string
}

/** What the desktop app shows. `certain` is false when the answer may be from before the card's last start. */
export type WifiView =
  | { kind: 'not-checked' }
  | { kind: 'unreadable' }
  | { kind: 'answer'; state: HandheldWifi; day: string; model: string; certain: boolean; staleReason: 'older-than-start' | 'no-start-time' | null }

const STATES: HandheldWifi[] = ['built-in', 'adapter', 'none', 'unknown']
const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/
const MODEL = /^[A-Za-z0-9 ._()-]{0,80}$/
const KEYS = ['format', 'state', 'time', 'model']

/** Reads the file text. Returns null when it is not a check file this app can trust. */
export function parseWifiCheck(text: string): WifiCheckFile | null {
  if (text.length > MAX_WIFI_CHECK_BYTES) return null
  const values: Record<string, string> = {}
  for (const line of text.split('\n')) {
    if (line === '') continue
    const at = line.indexOf('=')
    if (at < 1) return null
    const key = line.slice(0, at)
    if (!KEYS.includes(key) || key in values) return null
    values[key] = line.slice(at + 1)
  }
  if (values.format !== '1') return null
  const state = values.state as HandheldWifi
  if (!STATES.includes(state)) return null
  if (values.time === undefined || !isIsoTime(values.time)) return null
  const model = values.model ?? ''
  if (!MODEL.test(model)) return null
  return { state, time: values.time, model }
}

function isIsoTime(text: string): boolean {
  if (!ISO.test(text)) return false
  const date = new Date(text)
  return !Number.isNaN(date.getTime()) && date.toISOString() === text.replace('Z', '.000Z')
}

/** The day part of an ISO time, such as 2026-12-28. */
export function dayOf(time: string): string {
  return time.slice(0, 10)
}

/**
 * Says what to show. `file` is null when there is no check file, "bad" when there is one we cannot read.
 * `startTime` is the time of the card's last start (helper.json), or null when there is none.
 * A check older than that start is shown, but never as certain.
 */
export function wifiView(file: WifiCheckFile | null | 'bad', startTime: string | null): WifiView {
  if (file === null) return { kind: 'not-checked' }
  if (file === 'bad') return { kind: 'unreadable' }
  if (startTime === null) {
    return { kind: 'answer', state: file.state, day: dayOf(file.time), model: file.model, certain: false, staleReason: 'no-start-time' }
  }
  const older = file.time < startTime
  return {
    kind: 'answer',
    state: file.state,
    day: dayOf(file.time),
    model: file.model,
    certain: !older,
    staleReason: older ? 'older-than-start' : null
  }
}

/** The short word for each state, for the card's badge. Always shown next to the shape and the colour. */
export function wifiWord(state: HandheldWifi): string {
  if (state === 'built-in') return 'Wi-Fi ready'
  if (state === 'adapter') return 'Wi-Fi ready (USB adapter)'
  if (state === 'none') return 'No Wi-Fi'
  return "Couldn't tell"
}
