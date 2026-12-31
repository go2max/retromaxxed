/**
 * The emulator list the handheld writes (rk3326-studio/state/emulators.txt, see the boot script's probe_emulators): RetroArch
 * and the netplay cores, each with its size and SHA-256 when it could be read. Pure: the file is read in play-together-card.ts.
 *
 * The file is untrusted. Any line that does not match the format makes the whole file "unreadable", never a partial answer.
 */

export const EMULATORS_FILE = 'state/emulators.txt'
export const MAX_EMULATORS_BYTES = 8 * 1024

export type EntryState = 'found' | 'missing' | 'unreadable'

export interface EmulatorEntry {
  name: string
  kind: 'program' | 'core'
  state: EntryState
  size: number
  /** 64 hex characters when found, otherwise null. */
  sha256: string | null
  /** The version the program said, or null when it did not say. Cores never say one. */
  version: string | null
}

export type EmulatorsRead = { kind: 'file'; time: string; entries: EmulatorEntry[] } | { kind: 'unreadable' }

const NAME = /^[a-z0-9][a-z0-9_]{0,39}$/
const SHA = /^[0-9a-f]{64}$/
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/

/** Reads the file text. Returns "unreadable" for anything not in the format. */
export function parseEmulators(text: string): EmulatorsRead {
  if (text.length > MAX_EMULATORS_BYTES || text.includes('\r')) return { kind: 'unreadable' }
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  if (lines[0] !== 'format=1') return { kind: 'unreadable' }
  const timeLine = lines[1] ?? ''
  if (!timeLine.startsWith('time=') || !ISO.test(timeLine.slice(5))) return { kind: 'unreadable' }
  const entries: EmulatorEntry[] = []
  for (const line of lines.slice(2)) {
    const entry = parseEntry(line)
    if (!entry) return { kind: 'unreadable' }
    entries.push(entry)
  }
  return { kind: 'file', time: timeLine.slice(5), entries }
}

/** "name kind state size sha256 version". The version is the rest of the line, so it may contain spaces. */
function parseEntry(line: string): EmulatorEntry | null {
  const m = /^(\S+) (program|core) (found|missing|unreadable) (\d{1,12}) (\S+) (.+)$/.exec(line)
  if (!m) return null
  const [, name, kind, state, size, sha, version] = m as unknown as [string, string, string, EntryState, string, string, string]
  if (!NAME.test(name)) return null
  if (kind === 'program' && name !== 'retroarch') return null
  if (kind === 'core' && name === 'retroarch') return null
  if (state === 'found') {
    if (!SHA.test(sha)) return null
    return { name, kind: kind as 'program' | 'core', state, size: Number(size), sha256: sha, version: version === '-' ? null : version }
  }
  if (sha !== '-' || size !== '0' || version !== '-') return null
  return { name, kind: kind as 'program' | 'core', state, size: 0, sha256: null, version: null }
}
