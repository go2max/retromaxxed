/**
 * "Play together" (issue #128): the readiness check for two handhelds. Pure: no file, no card, no Electron.
 * The card reads live in play-together-card.ts; the steps and the games list live in their own files.
 *
 * Each check gives one answer:
 *   yes         both sides are known and agree.
 *   no          both sides are known and differ, or one side has no copy. The fix is in `todo`.
 *   cant-tell   a side could not be read, or the app does not read it yet. Never shown as "yes" or "no".
 *
 * Nothing here copies a game between handhelds. The page only says what is the same.
 */
import type { EmulatorEntry } from './emulator-file'
import type { HandheldWifi } from './wifi-check'

export type Answer = 'yes' | 'no' | 'cant-tell'

/** One game file, as read from one card. `sha256` is set only when the file was read in full. */
export type GameReading =
  | { kind: 'hash'; sha256: string }
  | { kind: 'missing' }
  | { kind: 'unreadable' }

/** The emulator list one card holds (state/emulators.txt): `missing` when the handheld has not written one yet. */
export type CoreReading = { kind: 'file'; entries: EmulatorEntry[] } | { kind: 'missing' } | { kind: 'unreadable' }

/** The system folder the chosen game sits in (for example "gba"), or null when the app cannot say. */
export type SystemReading = { kind: 'known'; folder: string } | { kind: 'unknown' }

/** The Wi-Fi answer from the handheld's own check file. `certain: false` (written before the last start) is "cant-tell". */
export type WifiReading = { kind: 'known'; state: HandheldWifi } | { kind: 'unknown' }

export interface SideReading {
  game: GameReading
  core: CoreReading
  system: SystemReading
  wifi: WifiReading
}

export type CheckId = 'game' | 'core' | 'wifi' | 'system'

export interface Check {
  id: CheckId
  answer: Answer
  /** The question, in plain words. */
  question: string
  /** One plain sentence saying what was found. */
  found: string
  /** What to do next. Empty for a "yes". */
  todo: string
}

const GAME_Q = 'Is the same game file on both?'
const CORE_Q = 'Is the same emulator and version on both?'
const WIFI_Q = 'Does each one have Wi-Fi?'
const SYSTEM_Q = 'Is the game in the same system folder on both?'

export function compareGame(host: GameReading, guest: GameReading): Check {
  const base = { id: 'game' as const, question: GAME_Q }
  if (host.kind === 'unreadable' || guest.kind === 'unreadable') {
    return { ...base, answer: 'cant-tell', found: "Couldn't read the game file on one card.", todo: 'Check the card is fully in and try again. Nothing was changed.' }
  }
  if (host.kind === 'missing' || guest.kind === 'missing') {
    const where = host.kind === 'missing' && guest.kind === 'missing' ? 'Neither card' : host.kind === 'missing' ? 'This card' : 'The other card'
    return {
      ...base,
      answer: 'no',
      found: `${where} has no copy of this game.`,
      todo: 'Put the same game file on both cards yourself, from a source you have the right to use. This page does not copy games.'
    }
  }
  if (host.sha256 === guest.sha256) return { ...base, answer: 'yes', found: 'The two files have the same checksum.', todo: '' }
  return {
    ...base,
    answer: 'no',
    found: 'The two files differ. Netplay needs the exact same file.',
    todo: 'Replace one copy with the other, from a source you have the right to use. This page does not copy games.'
  }
}

function byName(entries: EmulatorEntry[]): Map<string, EmulatorEntry> {
  return new Map(entries.map((e) => [e.name, e]))
}

/** "retroarch 1.19.0", or just the name when the program did not say its version. */
function labelOf(entry: EmulatorEntry): string {
  return entry.version ? `${entry.name} ${entry.version}` : entry.name
}

/**
 * RetroArch and the netplay cores, by checksum. Same: both found and the same SHA-256. Different: both found, not the same,
 * or found on one handheld only; the names say which one. Missing: a card with no list yet. Unreadable: never yes or no.
 */
export function compareCore(host: CoreReading, guest: CoreReading): Check {
  const base = { id: 'core' as const, question: CORE_Q }
  if (host.kind === 'unreadable' || guest.kind === 'unreadable') {
    return { ...base, answer: 'cant-tell', found: "Couldn't read the emulator list on one card.", todo: 'Start the handheld once with this card, then check again.' }
  }
  if (host.kind === 'missing' || guest.kind === 'missing') {
    const where = host.kind === 'missing' && guest.kind === 'missing' ? 'Neither card has' : host.kind === 'missing' ? 'This card has' : 'The other card has'
    return {
      ...base,
      answer: 'cant-tell',
      found: `${where} no emulator list yet.`,
      todo: 'Start the handheld once with this card, so it writes its emulator list. Then check again.'
    }
  }
  const h = byName(host.entries)
  const g = byName(guest.entries)
  const names = [...new Set([...h.keys(), ...g.keys()])].sort()
  const same: string[] = []
  const different: string[] = []
  const unknown: string[] = []
  for (const name of names) {
    const a = h.get(name)
    const b = g.get(name)
    if (a?.state === 'unreadable' || b?.state === 'unreadable') unknown.push(name)
    else if (a?.state === 'found' && b?.state === 'found') {
      if (a.sha256 === b.sha256) same.push(labelOf(a))
      else different.push(`${name}: this card ${labelOf(a)}, the other ${labelOf(b)} (different file)`)
    } else if (a?.state === 'found' || b?.state === 'found') {
      different.push(`${name}: only on ${a?.state === 'found' ? 'this card' : 'the other card'}`)
    }
  }
  if (different.length > 0) {
    return {
      ...base,
      answer: 'no',
      found: `Different: ${different.join('; ')}.`,
      todo: 'Update both handhelds so they have the same version and the same core files.'
    }
  }
  if (unknown.length > 0) {
    return { ...base, answer: 'cant-tell', found: `Couldn't read ${unknown.join(', ')} on one card.`, todo: 'Start the handheld once with this card, then check again.' }
  }
  if (same.length === 0) {
    return { ...base, answer: 'cant-tell', found: 'No RetroArch or netplay core was found on either card.', todo: 'Check that RetroArch and its cores are installed on both handhelds.' }
  }
  return { ...base, answer: 'yes', found: `The same on both: ${same.join(', ')}.`, todo: '' }
}

const WIFI_OK: HandheldWifi[] = ['built-in', 'adapter']

export function compareWifi(host: WifiReading, guest: WifiReading): Check {
  const base = { id: 'wifi' as const, question: WIFI_Q }
  if (host.kind === 'unknown' || guest.kind === 'unknown') {
    return {
      ...base,
      answer: 'cant-tell',
      found: "Couldn't read the Wi-Fi check on one card.",
      todo: 'Start RetroMaxxed on that handheld once, so it writes its Wi-Fi check, then try again.'
    }
  }
  const hostOk = WIFI_OK.includes(host.state)
  const guestOk = WIFI_OK.includes(guest.state)
  if (host.state === 'unknown' || guest.state === 'unknown') {
    return {
      ...base,
      answer: 'cant-tell',
      found: "One handheld couldn't tell whether it has Wi-Fi.",
      todo: 'Check the Wi-Fi light on that handheld, then try again.'
    }
  }
  if (hostOk && guestOk) return { ...base, answer: 'yes', found: 'Both have Wi-Fi.', todo: '' }
  return {
    ...base,
    answer: 'no',
    found: 'One handheld has no Wi-Fi, so it cannot join.',
    todo: 'Use a handheld with Wi-Fi, or add a USB Wi-Fi adapter that the adapter list shows as working.'
  }
}

export function compareSystem(host: SystemReading, guest: SystemReading): Check {
  const base = { id: 'system' as const, question: SYSTEM_Q }
  if (host.kind === 'unknown' || guest.kind === 'unknown') {
    return { ...base, answer: 'cant-tell', found: "Couldn't tell which system folder the game is in.", todo: 'Check the game is in the same system folder on both cards.' }
  }
  if (host.folder === guest.folder) return { ...base, answer: 'yes', found: `Both use the ${host.folder} folder.`, todo: '' }
  return {
    ...base,
    answer: 'no',
    found: `One has it in ${host.folder}, the other in ${guest.folder}.`,
    todo: 'Put the game in the same system folder on both cards.'
  }
}

/** The four checks in their fixed order. `game` and `system` need the same game chosen on both sides. */
export function readinessChecks(host: SideReading, guest: SideReading): Check[] {
  return [
    compareGame(host.game, guest.game),
    compareCore(host.core, guest.core),
    compareWifi(host.wifi, guest.wifi),
    compareSystem(host.system, guest.system)
  ]
}

/** One line for the whole page: what to do before trying the steps. */
export function readinessSummary(checks: Check[]): { ready: boolean; line: string } {
  const no = checks.filter((c) => c.answer === 'no')
  if (no.length > 0) return { ready: false, line: 'Not ready. Fix the "no" lines before you try to connect.' }
  const unknown = checks.filter((c) => c.answer === 'cant-tell')
  if (unknown.length > 0) return { ready: false, line: "Can't tell yet. Check the lines marked \"can't tell\" by hand, then run the check again." }
  return { ready: true, line: 'Everything that can be read matches. Follow the steps below.' }
}
