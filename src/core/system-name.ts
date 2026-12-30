import rawMarkers from '../../data/system-markers.json'
import { systemNameKey } from './system-name-words'

/**
 * Names one system from the parts of a card a computer can read (issue #6).
 * The markers live in data/system-markers.json. Each one has a public source link.
 * Reading never changes the card.
 */

export interface SystemMarker {
  /** "label": a partition label. "file": a file name at the root of the start-up (BOOT) partition. */
  kind: 'label' | 'file'
  value: string
  source: string
}

export interface KnownSystem {
  id: string
  name: string
  markers: SystemMarker[]
}

interface RawSystem {
  id?: unknown
  name?: unknown
  markers?: unknown
}

interface RawMarker {
  kind?: unknown
  value?: unknown
  source?: unknown
}

/** Reads the marker table. A system or marker without a name, a value or a source link is skipped. */
export function readKnownSystems(raw: unknown): KnownSystem[] {
  const list = (raw as { systems?: unknown } | null)?.systems
  if (!Array.isArray(list)) return []
  const systems: KnownSystem[] = []
  for (const item of list) {
    const entry = item as RawSystem
    if (typeof entry?.id !== 'string' || typeof entry.name !== 'string' || !Array.isArray(entry.markers)) continue
    const markers: SystemMarker[] = []
    for (const m of entry.markers as RawMarker[]) {
      const ok =
        (m?.kind === 'label' || m?.kind === 'file') &&
        typeof m.value === 'string' &&
        m.value.trim() !== '' &&
        typeof m.source === 'string' &&
        /^https:\/\//.test(m.source)
      if (ok) markers.push({ kind: m.kind as 'label' | 'file', value: m.value as string, source: m.source as string })
    }
    if (markers.length > 0) systems.push({ id: entry.id, name: entry.name, markers })
  }
  return systems
}

export const KNOWN_SYSTEMS: KnownSystem[] = readKnownSystems(rawMarkers)

/** What a computer could see of the card. */
export interface CardSignals {
  /** Partition labels as the computer reports them. Null when a partition has none. */
  labels: (string | null)[]
  /** Names at the root of the start-up partition. Null when it exists but couldn't be read, or there is none. */
  startUpFiles: string[] | null
  /** True when the card has a start-up partition, whether or not it could be read. */
  hasStartUpPartition: boolean
  /** The system name the handheld app wrote at its last start (see helper-system.ts). Optional: absent means none. */
  helper?: { state: 'none' | 'bad' | 'stale' | 'current' | 'undecided' | 'based-on'; name: string | null }
}

export type SystemNameStatus = 'certain' | 'most-likely' | 'cant-tell' | 'couldnt-tell' | 'unknown' | 'handheld-said'

export interface SystemName {
  status: SystemNameStatus
  /** The system's name when one was picked (certain or most likely). */
  system: string | null
  /** The systems that match, when the answer is "can't tell between". */
  candidates: string[]
  /** Plain sentences giving the reasons. Only our own marker names appear here, never names from the card. */
  evidence: string[]
  /** True when the name comes from the handheld's note, not from a marker. */
  fromNote?: boolean
}

/**
 * Works out which named system the card matches.
 * - certain: every marker we list for one system is on the card (none does yet).
 * - most likely: one marker for one system is on the card.
 * - can't tell between: two or more systems have markers on the card.
 * - couldn't tell: no marker was found, but the start-up partition couldn't be read to check its files.
 * - unknown: no marker was found on a card we could read.
 * - as the handheld said at its last start: the handheld's note names the system, it is not stale, and no marker names another.
 * The note only decides when it is current or undecided. A stale or unreadable note is said so in the evidence and not used.
 * When the note and a marker name different systems, the answer is "can't tell between" both.
 */
export function identifyKnownSystem(signals: CardSignals, systems: KnownSystem[] = KNOWN_SYSTEMS): SystemName {
  const fromMarkers = identifyFromMarkers(signals, systems)
  const helper = signals.helper ?? { state: 'none', name: null }
  const notes: string[] = []
  if (helper.state === 'bad') notes.push("The handheld's note from its last start couldn't be read, so it is not used.")
  if (helper.state === 'stale') {
    notes.push("The start-up partition was written after the handheld's last start, so that note is out of date and not used.")
  }
  if (helper.state === 'based-on' && helper.name) notes.push(`It is based on ${helper.name}.`)
  const usable = (helper.state === 'current' || helper.state === 'undecided') && helper.name !== null
  if (!usable) return { ...fromMarkers, evidence: [...fromMarkers.evidence, ...notes] }

  const name = helper.name!
  // The same system when the name parts agree, whatever the version, date, brackets or letter case.
  const otherMarkers = fromMarkers.system !== null && systemNameKey(fromMarkers.system) !== systemNameKey(name)
  if (fromMarkers.status === 'cant-tell' || otherMarkers) {
    const names = [...new Set([name, ...(fromMarkers.candidates.length > 0 ? fromMarkers.candidates : [fromMarkers.system!])])]
    return {
      status: 'cant-tell',
      system: null,
      candidates: names,
      evidence: [
        `The handheld's note says "${name}", but the card's markers name other systems. A computer can't tell which one it is.`,
        ...fromMarkers.evidence,
        ...notes
      ]
    }
  }
  const noteLine =
    helper.state === 'current'
      ? `The handheld's note from its last start says "${name}". It is text from the card, and it is not checked against the system files.`
      : `The handheld's note says "${name}", but the start-up partition's dates are too close to check it against the note's date, so this is most likely.`
  return {
    status: helper.state === 'current' ? 'handheld-said' : 'most-likely',
    system: name,
    candidates: [],
    evidence: [noteLine, ...fromMarkers.evidence, ...notes],
    fromNote: true
  }
}

function identifyFromMarkers(signals: CardSignals, systems: KnownSystem[]): SystemName {
  const labels = signals.labels.flatMap((l) => (l ? [l.toUpperCase()] : []))
  const files = signals.startUpFiles?.map((f) => f.toLowerCase()) ?? null
  // A file marker can't be checked when the partition holding it exists but couldn't be read.
  const filesUnchecked = files === null && signals.hasStartUpPartition

  const matches: { system: KnownSystem; hits: string[] }[] = []
  for (const system of systems) {
    const hits: string[] = []
    for (const marker of system.markers) {
      if (marker.kind === 'label') {
        if (labels.includes(marker.value.toUpperCase())) hits.push(`The card has a partition labelled ${marker.value}.`)
      } else if (files?.includes(marker.value.toLowerCase())) {
        hits.push(`The start-up partition has a file named ${marker.value}.`)
      }
    }
    if (hits.length > 0) matches.push({ system, hits })
  }

  if (matches.length === 0) {
    if (filesUnchecked) {
      return {
        status: 'couldnt-tell',
        system: null,
        candidates: [],
        evidence: ["The start-up partition couldn't be read, so its files couldn't be checked for a system name."]
      }
    }
    return {
      status: 'unknown',
      system: null,
      candidates: [],
      evidence: ['None of the markers we know for a named system was found on the parts this computer can read.']
    }
  }

  if (matches.length > 1) {
    const names = matches.map((m) => m.system.name)
    return {
      status: 'cant-tell',
      system: null,
      candidates: names,
      evidence: [
        `The card has markers for ${joinNames(names)}. A computer can't tell which one it is.`,
        ...matches.flatMap((m) => m.hits.map((h) => `${m.system.name}: ${h}`))
      ]
    }
  }

  const { system, hits } = matches[0]!
  // Certain only when we know two or more markers for this system and every one is on the card.
  const all = system.markers.length >= 2 && hits.length === system.markers.length
  const note = all
    ? `Every marker we know for ${system.name} is on the card.`
    : system.markers.length === 1
      ? `We know one marker for ${system.name}, and a label or file name alone can be copied, so this is not certain.`
      : `Only some of the markers for ${system.name} are on the card, so this is not certain.`
  return {
    status: all ? 'certain' : 'most-likely',
    system: system.name,
    candidates: [],
    evidence: [...hits, note]
  }
}

function joinNames(names: string[]): string {
  if (names.length <= 2) return names.join(' and ')
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** A short line for the card screen. */
export function systemNameLine(result: SystemName): string {
  switch (result.status) {
    case 'certain':
      return `Certain: ${result.system}`
    case 'most-likely':
      return `Most likely ${result.system}`
    case 'cant-tell':
      return `Can't tell between ${joinNames(result.candidates)}`
    case 'couldnt-tell':
      return "Couldn't tell"
    case 'handheld-said':
      return `${result.system}, as the handheld said at its last start`
    default:
      return 'Unknown'
  }
}
