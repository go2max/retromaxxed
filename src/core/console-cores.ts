/*
 * Reads the emulator and core lists from an EmulationStation es_systems.cfg text (read only). It only says what is on
 * the card: which systems, which emulators and which cores each one lists. It never writes. A file that cannot be read
 * is reported as a reason, never as an empty list. See docs/maintainers/work-log/61-console-emulator.md.
 */

export interface CoreEmulator {
  name: string
  cores: string[]
}

export interface CoreSystem {
  name: string
  emulators: CoreEmulator[]
}

export type CoreListResult =
  | { ok: true; systems: CoreSystem[]; skipped: number }
  | { ok: false; reason: string }

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i

export function readCoreList(text: string): CoreListResult {
  if (typeof text !== 'string' || text.trim() === '') {
    return { ok: false, reason: 'The system list file is empty.' }
  }
  const open = text.indexOf('<systemList')
  const close = text.lastIndexOf('</systemList>')
  if (open < 0) return { ok: false, reason: 'The file has no system list.' }
  if (close < 0 || close < open) return { ok: false, reason: 'The system list is cut off or damaged.' }

  const body = text.slice(open, close)
  const systems: CoreSystem[] = []
  let skipped = 0
  const systemBlocks = body.match(/<system>[\s\S]*?<\/system>/g) ?? []
  for (const block of systemBlocks) {
    const name = (block.match(/<name>([^<]*)<\/name>/) ?? [])[1]?.trim() ?? ''
    if (!NAME.test(name)) {
      skipped++
      continue
    }
    const emulators: CoreEmulator[] = []
    const emulatorBlocks = block.match(/<emulator\s+name="([^"]+)"\s*>[\s\S]*?<\/emulator>/g) ?? []
    for (const eb of emulatorBlocks) {
      const emuName = (eb.match(/<emulator\s+name="([^"]+)"/) ?? [])[1] ?? ''
      if (!NAME.test(emuName)) continue
      const cores: string[] = []
      for (const m of eb.matchAll(/<core(?:\s[^>]*)?>([^<]*)<\/core>/g)) {
        const core = (m[1] ?? '').trim()
        if (NAME.test(core) && !cores.includes(core)) cores.push(core)
      }
      emulators.push({ name: emuName, cores })
    }
    systems.push({ name, emulators })
  }
  return { ok: true, systems, skipped }
}

/** The cores this card lists for one system and emulator. Empty when the system or emulator is not there. */
export function coresOnCard(list: CoreSystem[], system: string, emulator: string): string[] {
  const sys = list.find((s) => s.name === system)
  const emu = sys?.emulators.find((e) => e.name === emulator)
  return emu ? [...emu.cores] : []
}

/**
 * Checks a choice before anything is written: the system must be on the card, the emulator must list the core, and
 * the reason says which. Nothing is returned as "fine" without that check.
 */
export function checkCoreChoice(
  list: CoreSystem[],
  choice: { system: string; emulator: string; core: string }
): { ok: true } | { ok: false; reason: string } {
  const sys = list.find((s) => s.name === choice.system)
  if (!sys) return { ok: false, reason: `The system "${choice.system}" is not on this card.` }
  const emu = sys.emulators.find((e) => e.name === choice.emulator)
  if (!emu) return { ok: false, reason: `"${choice.emulator}" is not listed for ${choice.system} on this card.` }
  if (!emu.cores.includes(choice.core)) {
    return { ok: false, reason: `The core "${choice.core}" is not on this card for ${choice.system}.` }
  }
  return { ok: true }
}
