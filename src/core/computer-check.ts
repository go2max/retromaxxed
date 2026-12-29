/**
 * "Check this computer" for Move to a new system. Pure decisions only: the main process looks at the disks, the
 * battery and the unpacker, and passes the facts in here. No Electron and no file reads, so the tests can run it.
 *
 * Rules:
 * - Folders on the same disk share one free-space number, and their needs are added together. The space is never
 *   counted twice.
 * - Only a known need that doesn't fit blocks a step. An estimate that doesn't fit warns and never blocks.
 * - A look that failed or never answered is "couldn't tell". It is never shown as fine, missing or empty.
 * - No computer paths leave this module: lines name folders by their purpose, and disks by number.
 */
import { formatFreeUp, SPACE_MARGIN } from './space-words'
import { SYSTEMS } from './systems'

/** How long one look at the computer may take before it is "couldn't tell". */
export const LOOK_LIMIT_MS = 3000

/** Space kept free after unpacking: the same margin the unpacker checks against (SPACE_MARGIN in os-image.ts). */
export const UNPACK_MARGIN_BYTES = SPACE_MARGIN

/**
 * The size of a system image is not in data/systems.json, and nothing here measures it until one is chosen. So
 * before a choice, the estimate is the largest card any listed system asks for (minCardBytes). A system image is
 * written to a card of at least that size, so this is a rough upper guess, not a measured size. It is an estimate
 * and it only warns. The same figure is used for the download, which is smaller when it is compressed: a guess
 * that is too big is safer than one that is too small.
 */
export const ESTIMATE_SYSTEM_BYTES = Math.max(...SYSTEMS.map((s) => s.minCardBytes))

export type Purpose = 'copy' | 'download' | 'unpack'

export interface FolderFact {
  purpose: Purpose
  /** False when the person hasn't chosen the folder yet. */
  chosen: boolean
  /** Folders with the same key are on the same disk. Null when the look failed. */
  disk: string | null
  /** Free bytes on that disk. Null when the look failed. */
  freeBytes: number | null
  /** Can this account write there? Null when the look failed. */
  writable: boolean | null
}

export interface Need {
  purpose: Purpose
  /** Bytes needed. Null when the size couldn't be worked out. */
  bytes: number | null
  /** True when the size is real (a file that exists, or a count made). False when it is an estimate. */
  known: boolean
}

export interface Facts {
  folders: FolderFact[]
  needs: Need[]
  power: 'battery' | 'mains' | null
  /**
   * found: null when the look failed. starts: null when it didn't answer or wasn't run.
   * setup: the program is there but lost its execute bit (npm does this). The app sets that itself before use.
   */
  unpacker: { found: boolean | null; starts: boolean | null; setup?: boolean }
  /** Looks still running. Their lines say "Looking…". Empty or missing when every look has answered. */
  pending?: PendingKey[]
}

export type LineState = 'fine' | 'attention' | 'unknown' | 'looking'

/** Keys of looks that are still running. A pending look is "Looking…", never "couldn't tell". */
export type PendingKey = 'power' | 'folder:copy' | 'folder:download' | 'folder:unpack' | 'size:copy' | 'unpacker'

export interface Line {
  id: string
  title: string
  state: LineState
  text: string
}

export interface DiskRow {
  /** "Disk 1", "Disk 2", in the order they were found. Never a drive letter or device name. */
  name: string
  /** Folders on this disk, by purpose. */
  purposes: Purpose[]
  needed: number
  free: number | null
  /** True when some of the need is an estimate. */
  estimate: boolean
  state: LineState
  /** How much to free, rounded up, as words. Null when nothing needs freeing. */
  freeUp: string | null
}

export interface Blocked {
  /** The flow step that can't go ahead: 1 copy, 3 system image. */
  step: 1 | 3
  text: string
}

export interface CheckResult {
  /** True when every line is fine. The window then shows one line and the rest under "Details". */
  ready: boolean
  lines: Line[]
  disks: DiskRow[]
  blocked: Blocked[]
  /** True on battery. The window asks to plug in before a card is written. */
  askPlugIn: boolean
  /** True while some look hasn't answered yet. The window asks again in a moment. */
  busy: boolean
}

const STEP_FOR: Record<Purpose, 1 | 3> = { copy: 1, download: 3, unpack: 3 }
const PLACE: Record<Purpose, string> = {
  copy: 'the folder for your copy of the old card',
  download: 'the Downloads folder',
  unpack: 'the folder where the system is unpacked'
}

/** Runs one look with a time limit. Resolves to `giveUp` when the look fails or doesn't answer in time. */
export async function withLimit<T>(work: () => Promise<T>, giveUp: T, ms = LOOK_LIMIT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(giveUp), ms)
  })
  try {
    return await Promise.race([work().catch(() => giveUp), limit])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export { formatFreeUp }

/** The needs for the flow, from what is known now. Estimates are marked, and the unpack need includes its margin. */
export function needFor(purpose: Purpose, bytes: number | null, known: boolean): Need {
  if (bytes === null) return { purpose, bytes: null, known: false }
  return { purpose, bytes: purpose === 'unpack' ? bytes + UNPACK_MARGIN_BYTES : bytes, known }
}

export function decide(facts: Facts): CheckResult {
  const lines: Line[] = []
  const blocked: Blocked[] = []

  // Disks: folders that share a key are one disk. Free space is taken once per disk.
  const diskOrder: string[] = []
  const freeOf = new Map<string, number | null>()
  for (const f of facts.folders) {
    if (!f.chosen || f.disk === null) continue
    if (!diskOrder.includes(f.disk)) diskOrder.push(f.disk)
    const known = freeOf.get(f.disk)
    if (known === undefined || (known === null && f.freeBytes !== null)) freeOf.set(f.disk, f.freeBytes)
  }
  const diskName = (key: string) => `Disk ${diskOrder.indexOf(key) + 1}`
  const pending = new Set<PendingKey>(facts.pending ?? [])
  const looking = (id: string, title: string): Line => ({ id, title, state: 'looking', text: 'Looking…' })

  // Power
  if (pending.has('power')) {
    lines.push(looking('power', 'Power'))
  } else if (facts.power === 'battery') {
    lines.push({ id: 'power', title: 'Power', state: 'attention', text: 'This computer is on battery. Plug it in before a card is written.' })
  } else if (facts.power === 'mains') {
    lines.push({ id: 'power', title: 'Power', state: 'fine', text: 'Not on battery.' })
  } else {
    lines.push({ id: 'power', title: 'Power', state: 'unknown', text: "Couldn't tell whether this computer is on battery." })
  }

  // Folders: can this account write there?
  for (const f of facts.folders) {
    const title = f.purpose === 'copy' ? 'Copy of the old card' : f.purpose === 'download' ? 'Downloads' : 'Unpacking'
    const id = `folder-${f.purpose}`
    // A folder not chosen yet has no line: it isn't a problem, and it is checked when it is chosen.
    if (!f.chosen) continue
    if (pending.has(`folder:${f.purpose}`)) {
      lines.push(looking(id, title))
    } else if (f.writable === null) {
      lines.push({ id, title, state: 'unknown', text: "Couldn't tell whether this account can write to the folder." })
    } else if (!f.writable) {
      lines.push({ id, title, state: 'attention', text: `This account can't write to ${PLACE[f.purpose]}.` })
    } else {
      lines.push({ id, title, state: 'fine', text: 'This account can write to the folder.' })
    }
  }
  // Disk rows
  const disks: DiskRow[] = []
  for (const key of diskOrder) {
    const here = facts.folders.filter((f) => f.chosen && f.disk === key).map((f) => f.purpose)
    const needsHere = facts.needs.filter((n) => here.includes(n.purpose))
    const unknownNeed = needsHere.some((n) => n.bytes === null)
    const known = needsHere.filter((n) => n.known && n.bytes !== null).reduce((s, n) => s + n.bytes!, 0)
    const all = needsHere.filter((n) => n.bytes !== null).reduce((s, n) => s + n.bytes!, 0)
    const free = freeOf.get(key) ?? null
    const estimate = needsHere.some((n) => !n.known && n.bytes !== null)
    const name = diskName(key)
    let state: LineState
    let freeUp: string | null = null
    let text: string
    const sizing = needsHere.some((n) => pending.has(`size:${n.purpose}` as PendingKey))
    if (free === null) {
      state = 'unknown'
      text = "Couldn't tell how much space is free."
    } else if (sizing) {
      state = 'looking'
      text = `Looking at how big the games and saves are. ${formatFreeUp(free)} free.`
    } else if (known > free) {
      // A known need that doesn't fit: block the steps that need it, and say how much to free.
      state = 'attention'
      freeUp = formatFreeUp(known - free)
      text = `Needs ${formatFreeUp(known)} for sure, ${formatFreeUp(free)} free. Free about ${freeUp}.`
      for (const n of needsHere) {
        if (!(n.known && n.bytes !== null)) continue
        blocked.push({ step: STEP_FOR[n.purpose], text: blockedText(n.purpose, name, n.bytes!, free) })
      }
    } else if (unknownNeed) {
      state = 'unknown'
      text = `Couldn't tell how much this needs. ${formatFreeUp(free)} free.`
    } else if (all <= free) {
      state = 'fine'
      text = `Needs ${formatFreeUp(all)}, ${formatFreeUp(free)} free.`
    } else {
      // Only estimates don't fit. This warns and never blocks.
      state = 'attention'
      freeUp = formatFreeUp(all - free)
      text = `May need ${freeUp} more. The size is an estimate, so this doesn't stop anything.`
    }
    if (estimate && state === 'fine') text += ' Part of this is an estimate.'
    disks.push({ name, purposes: here, needed: all, free, estimate, state, freeUp })
    lines.push({ id: `space-${key}`, title: `Space on ${name}`, state, text })
  }
  // Folders that couldn't be placed on a disk: the space line says so.
  for (const f of facts.folders) {
    if (f.chosen && f.disk === null) {
      lines.push({ id: `space-${f.purpose}`, title: 'Space', state: 'unknown', text: "Couldn't tell which disk this folder is on, so its space isn't counted." })
    }
  }

  // Unpacker
  if (pending.has('unpacker')) {
    lines.push(looking('unpacker', 'Unpacking program'))
  } else if (facts.unpacker.found === true && facts.unpacker.setup) {
    lines.push({ id: 'unpacker', title: 'Unpacking program', state: 'fine', text: 'The program that unpacks systems is there. The app sets it up before it is used.' })
  } else if (facts.unpacker.found === null) {
    lines.push({ id: 'unpacker', title: 'Unpacking program', state: 'unknown', text: "Couldn't tell whether the program that unpacks systems is there." })
  } else if (!facts.unpacker.found) {
    lines.push({ id: 'unpacker', title: 'Unpacking program', state: 'attention', text: "The program that unpacks systems is missing or can't be run. Archives can't be opened." })
  } else if (facts.unpacker.starts === null) {
    lines.push({ id: 'unpacker', title: 'Unpacking program', state: 'unknown', text: "Couldn't tell whether the program that unpacks systems starts." })
  } else if (!facts.unpacker.starts) {
    lines.push({ id: 'unpacker', title: 'Unpacking program', state: 'attention', text: 'The program that unpacks systems is there but does not start.' })
  } else {
    lines.push({ id: 'unpacker', title: 'Unpacking program', state: 'fine', text: 'The program that unpacks systems starts.' })
  }

  const ready = lines.every((l) => l.state === 'fine')
  return { ready, lines, disks, blocked: dedupeBlocked(blocked), askPlugIn: facts.power === 'battery', busy: pending.size > 0 }
}

/**
 * The words for a step that can't go ahead for lack of room. Plain: how much the games need, how much is free, and
 * what the person can do. The copy's words name the three ways out. Other steps keep the short words.
 */
export function blockedText(purpose: Purpose, disk: string, need: number, free: number): string {
  if (purpose === 'copy') {
    return `The games and saves on the old card need ${formatFreeUp(need)}, and ${disk} has ${formatFreeUp(free)} free. Choose a folder on another drive, copy only the saves or the consoles you pick, or leave this step out if a copy already exists.`
  }
  return `Not enough space on ${disk}. Free about ${formatFreeUp(need - free)} to go ahead.`
}

function dedupeBlocked(items: Blocked[]): Blocked[] {
  const seen = new Set<string>()
  return items.filter((b) => {
    const key = `${b.step}:${b.text}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
