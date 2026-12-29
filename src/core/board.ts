/**
 * Says which board a card was made for: a known board, a likely clone, can't tell, or a blank card (issue #5).
 * Signs come from data/board-signs.json. Nothing here is guessed: a card with no matching sign is "can't tell",
 * never "genuine". Only reads; it never changes the card.
 */
import rawSigns from '../../data/board-signs.json'
import { SYSTEMS, type SystemEntry } from './systems'
import type { DtbFile, Partition } from './types'

export type SignKind = 'dtb-name' | 'partition-label' | 'dtb-sha256'

export interface BoardSign {
  id: string
  kind: SignKind
  /** Lower-case for file names and hashes, upper-case for partition labels. */
  value: string
  points: 'clone' | 'genuine'
  /** Required for a genuine sign: the board the public source names. */
  board: string | null
  /** A clone sign the source ties to a V20 board. Off unless the source says so. */
  v20: boolean
  /** Plain sentence for the person. */
  note: string
  source: { title: string; url: string }
}

export type BoardAnswer = 'known' | 'likely-clone' | 'cant-tell' | 'blank'

export interface BoardResult {
  answer: BoardAnswer
  /** Named board, only for a known answer. */
  board: string | null
  /** True when a matched clone sign is tied to a V20 board. */
  v20Clone: boolean
  /** The file names and partition labels the answer is based on. */
  basedOn: string[]
  /** Plain sentences: what was matched, or why the answer is "can't tell". */
  evidence: string[]
  /** The system's warning about speaker damage, when v20Clone is true. Null otherwise. */
  speakerWarning: string | null
}

export interface BoardInput {
  dtbs: DtbFile[]
  partitions: Partition[]
  hasBootIni: boolean
  /** False when a start-up or games folder could not be read. Then nothing counts as blank. */
  readFailed: boolean
}

const KINDS: readonly SignKind[] = ['dtb-name', 'partition-label', 'dtb-sha256']
const HASH = /^[0-9a-f]{64}$/
/** Partition names that mean the card holds a system or games. A card with none of them can be blank. */
const KNOWN_LABELS = new Set(['BOOT', 'EMUELEC', 'EEROMS', 'EASYROMS'])

function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' && v.length <= 300 ? v.trim() : null
}

/**
 * Reads the signs list. A sign with the wrong shape is skipped, so one bad entry can't break the rest.
 * A genuine sign must be a SHA-256 with a board name. A clone sign must be a file name or a partition label.
 */
export function readBoardSigns(raw: unknown): BoardSign[] {
  const list = (raw as { signs?: unknown } | null)?.signs
  if (!Array.isArray(list)) return []
  const out: BoardSign[] = []
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue
    const s = item as Record<string, unknown>
    const id = text(s.id)
    const kind = KINDS.find((k) => k === s.kind)
    const value = text(s.value)
    const note = text(s.note)
    const src = s.source as Record<string, unknown> | undefined
    const title = text(src?.title)
    const url = text(src?.url)
    if (!id || !kind || !value || !note || !title || !url || !/^https:\/\//.test(url)) continue
    const board = text(s.board)
    if (s.points === 'genuine') {
      if (kind !== 'dtb-sha256' || !HASH.test(value.toLowerCase()) || !board) continue
      out.push({ id, kind, value: value.toLowerCase(), points: 'genuine', board, v20: false, note, source: { title, url } })
    } else if (s.points === 'clone') {
      if (kind === 'dtb-sha256') continue
      const v = kind === 'dtb-name' ? value.toLowerCase() : value.toUpperCase()
      out.push({ id, kind, value: v, points: 'clone', board: null, v20: s.v20 === true, note, source: { title, url } })
    }
  }
  return out
}

export const BOARD_SIGNS: BoardSign[] = readBoardSigns(rawSigns)

function speakerWarningFrom(systems: readonly SystemEntry[]): string | null {
  for (const system of systems) {
    const first = system.cloneWarnings[0]
    if (first) return first
  }
  return null
}

/**
 * The answer for one card. Files in use decide when boot.ini names any that exist, as with the screen.
 * A genuine answer needs one board. A clone sign with a genuine sign, or two boards, is "can't tell".
 */
export function identifyBoard(
  input: BoardInput,
  signs: readonly BoardSign[] = BOARD_SIGNS,
  systems: readonly SystemEntry[] = SYSTEMS
): BoardResult {
  const active = input.dtbs.filter((d) => d.active)
  const files = active.length > 0 ? active : input.dtbs
  const names = files.map((d) => d.name.toLowerCase())
  const hashes = new Map<string, string>()
  for (const d of files) if (d.readable && d.sha256) hashes.set(d.sha256.toLowerCase(), d.name)
  const labels = input.partitions.flatMap((p) => (p.label ? [p.label.trim().toUpperCase()] : []))

  const matched: { sign: BoardSign; basis: string }[] = []
  for (const sign of signs) {
    if (sign.kind === 'dtb-name' && names.includes(sign.value)) {
      matched.push({ sign, basis: files.find((d) => d.name.toLowerCase() === sign.value)!.name })
    } else if (sign.kind === 'dtb-sha256' && hashes.has(sign.value)) {
      matched.push({ sign, basis: hashes.get(sign.value)! })
    } else if (sign.kind === 'partition-label' && labels.includes(sign.value)) {
      matched.push({ sign, basis: `partition ${sign.value}` })
    }
  }

  const genuine = matched.filter((m) => m.sign.points === 'genuine')
  const clones = matched.filter((m) => m.sign.points === 'clone')
  const boards = new Set(genuine.map((m) => m.sign.board!))
  const basedOn = [...new Set(matched.map((m) => m.basis))]
  const base = { v20Clone: false, speakerWarning: null as string | null }

  if (genuine.length > 0 && clones.length === 0 && boards.size === 1) {
    return {
      answer: 'known',
      board: [...boards][0]!,
      ...base,
      basedOn,
      evidence: genuine.map((m) => `${m.basis} matches the record for ${m.sign.board}.`)
    }
  }
  if (clones.length > 0 && genuine.length === 0) {
    const v20Clone = clones.some((m) => m.sign.v20)
    return {
      answer: 'likely-clone',
      board: null,
      v20Clone,
      speakerWarning: v20Clone ? speakerWarningFrom(systems) : null,
      basedOn,
      evidence: [
        'These signs point to a clone. They are not proof, and a clone can use the same board as the original.',
        ...clones.map((m) => `${m.basis}: ${m.sign.note}`)
      ]
    }
  }
  if (matched.length > 0) {
    return {
      answer: 'cant-tell',
      board: null,
      ...base,
      basedOn,
      evidence: [
        'The signs on this card point different ways, or name more than one board. Can\'t tell which board this is.',
        ...matched.map((m) => `${m.basis} ${m.sign.points === 'genuine' ? `matches ${m.sign.board}` : 'is a clone sign'}.`)
      ]
    }
  }

  const blank =
    input.partitions.length > 0 &&
    input.partitions.every((p) => p.mountPath !== null) &&
    input.dtbs.length === 0 &&
    !input.hasBootIni &&
    !input.readFailed &&
    !labels.some((l) => KNOWN_LABELS.has(l))
  if (blank) {
    return {
      answer: 'blank',
      board: null,
      ...base,
      basedOn: [],
      evidence: ['The card has no start-up files or known partition names. It is blank or freshly formatted, so it can\'t show a board.']
    }
  }
  return {
    answer: 'cant-tell',
    board: null,
    ...base,
    basedOn: [...new Set([...input.dtbs.map((d) => d.name), ...labels])],
    evidence: [
      input.readFailed
        ? 'Part of the card could not be read, so no sign was checked fully. Can\'t tell which board this is.'
        : 'No sign we know matched this card. That does not mean the board is genuine. Can\'t tell which board this is.'
    ]
  }
}
