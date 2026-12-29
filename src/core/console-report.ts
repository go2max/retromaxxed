/*
 * The emulator and core per console. The handheld app writes console-report.txt on the card at each start: which
 * consoles its system list offers, with the emulators and cores, and the two values it finds now. The desktop reads it
 * here and shows it; the choice goes back as console-cores.txt, one "system<TAB>emulator<TAB>core" line per console.
 * Both sides check names the same way. Nothing here is run or used as a path.
 */

export const REPORT_FILE = 'console-report.txt'
export const CHOICE_FILE = 'console-cores.txt'
export const MAX_REPORT_BYTES = 65536
export const MAX_CHOICE_BYTES = 4096
const MAX_CHOICE_LINES = 200

const NAME = /^[a-z0-9_]{1,40}$/

export interface ConsoleCore {
  emulator: string
  core: string
}

export interface ConsoleEntry {
  system: string
  /** The emulator and core the system list offers, grouped by emulator. */
  emulators: { name: string; cores: string[] }[]
  /** The values in es_settings.cfg now; null when the handheld reported none. */
  current: ConsoleCore | null
}

export type ConsoleReport =
  | { status: 'ok'; os: string; consoles: ConsoleEntry[] }
  | { status: 'unreadable'; os: string; consoles: [] }
  | { status: 'damaged'; reason: string }

export function isConsoleName(value: unknown): value is string {
  return typeof value === 'string' && NAME.test(value)
}

/** Reads the report. Anything that does not fit the format is "damaged", never an empty list. */
export function parseConsoleReport(text: string): ConsoleReport {
  if (typeof text !== 'string' || text.length > MAX_REPORT_BYTES) return { status: 'damaged', reason: 'The report is too big or empty.' }
  const lines = text.split(/\r?\n/).filter((line) => line !== '')
  if (lines[0] !== 'format=1') return { status: 'damaged', reason: 'The report is not in a format this app reads.' }
  let status: string | null = null
  let os = ''
  const byName = new Map<string, ConsoleEntry>()
  const order: string[] = []
  const entry = (system: string): ConsoleEntry => {
    let found = byName.get(system)
    if (!found) {
      found = { system, emulators: [], current: null }
      byName.set(system, found)
      order.push(system)
    }
    return found
  }
  for (const line of lines.slice(1)) {
    if (line.startsWith('status=')) {
      status = line.slice(7)
    } else if (line.startsWith('os=')) {
      os = line.slice(3).replace(/[^A-Za-z0-9 ._()-]/g, '').slice(0, 80)
    } else if (line.startsWith('listed=')) {
      const parts = line.slice(7).split('\t')
      if (parts.length !== 3 || !isConsoleName(parts[0]) || !isConsoleName(parts[1]) || !isConsoleName(parts[2])) {
        return { status: 'damaged', reason: 'A line of the report names something this app does not accept.' }
      }
      const [system, emulator, core] = parts as [string, string, string]
      const found = entry(system)
      let group = found.emulators.find((e) => e.name === emulator)
      if (!group) {
        group = { name: emulator, cores: [] }
        found.emulators.push(group)
      }
      if (!group.cores.includes(core)) group.cores.push(core)
    } else if (line.startsWith('current=')) {
      const parts = line.slice(8).split('\t')
      if (parts.length !== 3 || !isConsoleName(parts[0])) return { status: 'damaged', reason: 'A current line in the report is not valid.' }
      const [system, emulator, core] = parts as [string, string, string]
      entry(system).current = isConsoleName(emulator) && isConsoleName(core) ? { emulator, core } : null
    } else {
      return { status: 'damaged', reason: 'The report has a line this app does not know.' }
    }
  }
  if (status === 'unreadable') return { status: 'unreadable', os, consoles: [] }
  if (status !== 'ok') return { status: 'damaged', reason: 'The report does not say whether the system list could be read.' }
  return { status: 'ok', os, consoles: order.map((s) => byName.get(s)!) }
}

/** Checks one choice against the report. The reason is shown to the person; nothing is written when it fails. */
export function checkConsoleChoice(
  report: { consoles: ConsoleEntry[] },
  choice: { system: string; emulator: string; core: string }
): { ok: true } | { ok: false; reason: string } {
  const found = report.consoles.find((c) => c.system === choice.system)
  if (!found) return { ok: false, reason: `${choice.system} is not on this card's system list.` }
  const emu = found.emulators.find((e) => e.name === choice.emulator)
  if (!emu) return { ok: false, reason: `${choice.emulator} is not listed for ${choice.system}.` }
  if (!emu.cores.includes(choice.core)) return { ok: false, reason: `${choice.core} is not listed for ${choice.system} with ${choice.emulator}.` }
  return { ok: true }
}

/** The text the handheld reads, or null when a choice is not valid. Only names from the report can get here. */
export function formatChoiceFile(choices: { system: string; emulator: string; core: string }[]): string | null {
  if (choices.length > MAX_CHOICE_LINES) return null
  const seen = new Set<string>()
  const lines: string[] = []
  for (const c of choices) {
    if (!isConsoleName(c.system) || !isConsoleName(c.emulator) || !isConsoleName(c.core) || seen.has(c.system)) return null
    seen.add(c.system)
    lines.push(`${c.system}\t${c.emulator}\t${c.core}`)
  }
  return lines.length === 0 ? '' : lines.join('\n') + '\n'
}

/** The tested label, only for a list entry that has the same system, emulator, core and handheld version. */
export function testedNote(
  tested: { system: string; emulator: string; core: string; version: string; tester: string }[],
  system: string,
  choice: ConsoleCore,
  os: string
): { version: string; tester: string } | null {
  const hit = tested.find((t) => t.system === system && t.emulator === choice.emulator && t.core === choice.core && t.version === os)
  return hit ? { version: hit.version, tester: hit.tester } : null
}
