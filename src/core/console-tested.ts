import testedJson from '../../data/console-core-tested.json'

/*
 * The only place that may call a combination "tested". An entry counts only with system, emulator, core, version and
 * tester all filled in. Anything else is left out and counted, never shown as tested. The file starts empty.
 */

export interface TestedEntry {
  system: string
  emulator: string
  core: string
  version: string
  tester: string
}

const FIELDS: (keyof TestedEntry)[] = ['system', 'emulator', 'core', 'version', 'tester']

export function checkTestedEntries(raw: unknown): { entries: TestedEntry[]; leftOut: number } {
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { entries?: unknown }).entries)
    ? (raw as { entries: unknown[] }).entries
    : []
  const entries: TestedEntry[] = []
  let leftOut = 0
  for (const item of list) {
    const ok = item && typeof item === 'object' && FIELDS.every((f) => {
      const v = (item as Record<string, unknown>)[f]
      return typeof v === 'string' && v.trim() !== ''
    })
    if (ok) entries.push(item as TestedEntry)
    else leftOut++
  }
  return { entries, leftOut }
}

export function testedFor(system: string, emulator: string, core: string, raw: unknown = testedJson) {
  const { entries } = checkTestedEntries(raw)
  return entries.find((e) => e.system === system && e.emulator === emulator && e.core === core) ?? null
}
