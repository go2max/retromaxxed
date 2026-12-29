import { readdir, readFile, stat } from 'node:fs/promises'
/**
 * Reads the system name the handheld app wrote at its last start (rk3326-studio/helper.json, "system").
 * The handheld copies it from its own system file (PRETTY_NAME), so it is the one name a computer can see
 * from the games partition. It is still text from the card: it is checked, shown in quotes, never used as a path.
 * Reading changes nothing on the card.
 */

/** The file is small. Anything bigger is not what the handheld writes. */
const MAX_HELPER_BYTES = 64 * 1024
/** Limits the list of start-up files we compare dates with. The start-up folder holds a few dozen at most. */
const MAX_BOOT_ENTRIES = 500
/** FAT cards keep dates to two seconds, so closer dates can't be ordered. */
const DATE_TOLERANCE_MS = 2000

export type HelperState =
  /** No note, or a note from an older app with no system name. Markers decide alone. */
  | 'none'
  /** A note is there but can't be read or its name is not valid. It is not used. */
  | 'bad'
  /** The start-up partition was written after the last start. That note describes an older system. */
  | 'stale'
  /** The note is newer than the start-up partition: the name is what the handheld saw at its last start. */
  | 'current'
  /** The note is there, but the dates are too close, or the start-up partition's files can't be dated. Most likely. */
  | 'undecided'
  /** The note names only the general Linux system it is based on (Debian, Ubuntu). It is not the system's name. */
  | 'based-on'

export interface HelperReading {
  state: HelperState
  /** The checked system name, only for current or undecided. */
  name: string | null
}

const NONE: HelperReading = { state: 'none', name: null }

/** The same characters the handheld keeps when it writes the name. Anything else makes the name invalid. */
const NAME_PATTERN = /^[A-Za-z0-9 ._()-]{1,80}$/

/** Returns the checked name, or null when the text is not a plain name. */
export function checkHelperSystemName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.trim()
  return NAME_PATTERN.test(name) ? name : null
}

/**
 * Turns the note's text into a reading, with no date check yet.
 * Null text (no file) is 'none'. A note with no "system" key (an older app) is 'none' too.
 */
export function parseHelperNote(text: string | null): { state: 'none' | 'bad' | 'ok'; name: string | null } {
  if (text === null) return { state: 'none', name: null }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return { state: 'bad', name: null }
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return { state: 'bad', name: null }
  const record = data as Record<string, unknown>
  if (!('system' in record)) return { state: 'none', name: null }
  const name = checkHelperSystemName(record.system)
  return name ? { state: 'ok', name } : { state: 'bad', name: null }
}

/**
 * Decides whether the note describes the system on the card now.
 * The start-up (BOOT) partition is rewritten when a system image is flashed, so its newest file date is compared with
 * the note's date: a later start-up date means the card was rewritten after the last start, and the note is stale.
 * Dates within two seconds can't be ordered, and unreadable dates can't be checked: both are "undecided".
 * Limits: a rewrite that keeps older file dates (some copy tools do) can't be seen here. Only a real card can show that.
 */
export async function readHelperSystem(gamesFolder: string | null, bootFolder: string | null): Promise<HelperReading> {
  if (gamesFolder === null) return NONE
  const notePath = `${gamesFolder}/rk3326-studio/helper.json`
  const info = await stat(notePath).catch(() => null)
  if (!info) return NONE
  if (!info.isFile() || info.size > MAX_HELPER_BYTES) return { state: 'bad', name: null }
  const text = await readFile(notePath, 'utf8').catch(() => null)
  const parsed = parseHelperNote(text)
  if (parsed.state === 'none') return NONE
  if (parsed.state === 'bad' || parsed.name === null) return { state: 'bad', name: null }

  const bootNewest = bootFolder === null ? undefined : await newestStartUpDate(bootFolder)
  if (isGeneralLinuxName(parsed.name)) return { state: 'based-on', name: parsed.name }
  if (bootNewest === undefined) return { state: 'undecided', name: parsed.name }
  if (bootNewest > info.mtimeMs + DATE_TOLERANCE_MS) return { state: 'stale', name: null }
  if (bootNewest >= info.mtimeMs - DATE_TOLERANCE_MS) return { state: 'undecided', name: parsed.name }
  return { state: 'current', name: parsed.name }
}

/** Words that only say what a system is based on. A name made of these (and versions or codenames) is not the system's name. */
const GENERAL_WORDS = new Set(['debian', 'ubuntu', 'armbian', 'raspbian', 'gnu', 'linux', 'gnulinux', 'lts'])
const CODENAMES = new Set(['bookworm', 'bullseye', 'buster', 'trixie', 'jammy', 'noble', 'focal', 'bionic', 'lunar', 'mantic'])

/** True when the name is only a general Linux name, such as "Debian GNU/Linux 12 (bookworm)". Such a name is never shown as the system. */
export function isGeneralLinuxName(name: string): boolean {
  const words = name
    .replace(/\([^)]*\)/g, ' ')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w !== '')
  return words.length > 0 && words.every((w) => GENERAL_WORDS.has(w) || CODENAMES.has(w))
}

/**
 * The part of a name that says which system it is: no version, date, brackets or letter case.
 * "dArkOSRE 2.0 (2025-08)" and "dArkOSRE" give the same key. "dArkOS" and "dArkOSRE" do not.
 */
export function systemNameKey(name: string): string {
  return name
    .replace(/\([^)]*\)/g, ' ')
    .split(/\s+/)
    .filter((w) => w !== '' && !/\d/.test(w))
    .join(' ')
    .toLowerCase()
}

/** The newest date of the files at the root of the start-up partition. Undefined when any of them can't be dated. */
async function newestStartUpDate(bootFolder: string): Promise<number | undefined> {
  const names = await readdir(bootFolder).catch(() => null)
  if (names === null || names.length > MAX_BOOT_ENTRIES) return undefined
  let newest = 0
  for (const name of names) {
    // Mac files (.DS_Store, ._ files) are written when the card is opened, not at a start, so they don't count.
    if (name.startsWith('.')) continue
    const info = await stat(`${bootFolder}/${name}`).catch(() => null)
    if (!info) return undefined
    if (info.isFile() && info.mtimeMs > newest) newest = info.mtimeMs
  }
  return newest === 0 ? undefined : newest
}
