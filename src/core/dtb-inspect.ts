/**
 * Reads a DTB (device tree blob: the file that tells the system which hardware it has) in a form people can read:
 * one line per entry, a plain-words summary of the screen, sound, buttons, battery and lights, a comparison of two
 * files entry by entry, and a text report. Only ever reads. Built on walkDtb, so damaged input gives partial
 * results and never throws.
 */
import { createHash } from 'node:crypto'
import { walkDtb, type DtbProperty } from './dtb'

/** Real hardware files are well under 1 MB. Bigger input is refused before it is read. */
export const MAX_INSPECT_BYTES = 8 * 1024 * 1024
/** Shown numbers per value. The full value is kept for comparing. */
const NUMBERS_SHOWN = 32
const BYTES_SHOWN = 32
/** Longest readable value we show in one line. */
const TEXT_SHOWN = 300
/** Most lines per summary group. */
const LINES_SHOWN = 12
/** Most labels listed for one node. */
const LABELS_SHOWN = 24

export interface Entry {
  /** Node path, such as "/" or "/i2c@ff180000/pmic@20". */
  path: string
  name: string
  /** Counts repeated names inside one node, from 0. */
  index: number
  /** Raw value, for comparing. Not sent to the window. */
  value: Uint8Array
  /** Readable form of the value. See describeValue. */
  text: string
}

export interface Inspection {
  label: string
  size: number
  sha256: string
  /** False when the file was damaged or cut short. The entries read before that point are kept. */
  complete: boolean
  entries: Entry[]
  /** Internal reference number to node path, from the phandle properties. Numbers that clash are left out. */
  phandles: Map<number, string>
}

export function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function u32(bytes: Uint8Array, at = 0): number {
  return ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0
}

const hex32 = (n: number) => n.toString(16).padStart(8, '0')

/** The value as a list of printable strings, or null when it is not one. */
export function stringsOf(value: Uint8Array): string[] | null {
  if (value.length === 0) return null
  const body = value[value.length - 1] === 0 ? value.subarray(0, value.length - 1) : value
  const parts: string[] = []
  let start = 0
  for (let i = 0; i <= body.length; i++) {
    if (i < body.length && body[i] !== 0) continue
    if (i === start) return null
    let text = ''
    for (let j = start; j < i; j++) {
      const b = body[j]!
      if (b < 0x20 || b > 0x7e) return null
      text += String.fromCharCode(b)
    }
    parts.push(text)
    start = i + 1
  }
  return parts.length > 0 ? parts : null
}

function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

/**
 * The readable form of one value. Text lists are shown in quotes, a 4-byte value as a number, other whole
 * numbers as <0x… …>. Internal numbers name their node when `phandles` knows them. Anything else is shown
 * as bytes. Nothing is interpreted beyond that.
 */
export function describeValue(value: Uint8Array, phandles?: Map<number, string>): string {
  if (value.length === 0) return 'empty (a yes or no flag)'
  const strings = stringsOf(value)
  if (strings) return clip(strings.map((s) => `"${s.replace(/"/g, '\\"')}"`).join(', '), TEXT_SHOWN)

  if (value.length % 4 === 0) {
    const count = value.length / 4
    const shown: string[] = []
    for (let i = 0; i < Math.min(count, NUMBERS_SHOWN); i++) {
      const n = u32(value, i * 4)
      const node = phandles?.get(n)
      shown.push(node ? `0x${n.toString(16)} (${node})` : `0x${n.toString(16)}`)
    }
    if (count === 1) {
      const n = u32(value)
      const node = phandles?.get(n)
      return clip(`${n} (0x${hex32(n)})${node ? ` ${node}` : ''}`, TEXT_SHOWN)
    }
    const more = count > NUMBERS_SHOWN ? ` … ${count} numbers in all` : ''
    return clip(`<${shown.join(' ')}>${more}`, TEXT_SHOWN)
  }

  const bytes = Array.from(value.subarray(0, BYTES_SHOWN), (b) => b.toString(16).padStart(2, '0')).join(' ')
  return `${value.length} bytes: ${bytes}${value.length > BYTES_SHOWN ? ' …' : ''}`
}

/** Internal reference numbers to node paths. A number that two nodes both claim is left out, so it is never hidden. */
function phandleMap(props: DtbProperty[]): Map<number, string> {
  const map = new Map<number, string>()
  const clashes = new Set<number>()
  for (const p of props) {
    if ((p.name !== 'phandle' && p.name !== 'linux,phandle') || p.value.length !== 4) continue
    const n = u32(p.value)
    if (clashes.has(n)) continue
    const prior = map.get(n)
    if (prior !== undefined && prior !== p.path) {
      map.delete(n)
      clashes.add(n)
      continue
    }
    map.set(n, p.path)
  }
  return map
}

/**
 * Why a file is not read at all: it starts like a device tree but is shorter than its header says (cut off),
 * or it is not one. Only meaningful when inspect returns null.
 */
export function whyNotDtb(bytes: Uint8Array): 'cut-off' | 'not-a-device-tree' {
  if (bytes.byteLength >= 8 && u32(bytes, 0) === 0xd00dfeed && u32(bytes, 4) > bytes.byteLength) return 'cut-off'
  return 'not-a-device-tree'
}

/** Reads a whole file. Null when the bytes are not a device tree at all. */
export function inspect(bytes: Uint8Array, label: string): Inspection | null {
  const walked = walkDtb(bytes)
  if (!walked) return null
  const phandles = phandleMap(walked.properties)
  const entries: Entry[] = walked.properties.map((p) => ({
    path: p.path,
    name: p.name,
    index: p.index,
    value: p.value,
    text: describeValue(p.value, phandles)
  }))
  return { label, size: bytes.byteLength, sha256: sha256Of(bytes), complete: walked.complete, entries, phandles }
}

export type GroupId = 'screen' | 'sound' | 'buttons' | 'battery' | 'lights'

export interface SummaryGroup {
  id: GroupId
  title: string
  found: boolean
  /** Plain lines about what was found. Empty when nothing was found. */
  lines: string[]
}

export interface Summary {
  model: string | null
  compatible: string[]
  groups: SummaryGroup[]
}

/** Pin settings, clock and voltage tables, and CPU and memory timing. They match the words below but are not parts. */
const NOT_A_PART = /pin|pcfg|clk|sdi|sdo|lrc|bclk|mclk|\dch|pmu|cpu|opp|ddr|sleep|regulator|thermal/

const GROUPS: { id: GroupId; title: string; match: RegExp }[] = [
  { id: 'screen', title: 'Screen', match: /panel|display|lcd|dsi|lvds|backlight|screen|vop/ },
  { id: 'sound', title: 'Sound', match: /sound|audio|codec|i2s|speaker|headphone|dai|pdm/ },
  { id: 'buttons', title: 'Buttons and sticks', match: /key|button|joy|stick|analog|axis|dpad|gamepad/ },
  { id: 'battery', title: 'Battery', match: /batt|charg|fuel|\bbat/ },
  { id: 'lights', title: 'Lights', match: /led|indicator|\blight/ }
]

/** The top-level names and the parts people ask about. Each part that is not in the file is reported as unrecognised. */
export function summarize(file: Inspection): Summary {
  const top = (name: string) => file.entries.find((e) => e.path === '/' && e.name === name)
  const model = stringsOf(top('model')?.value ?? new Uint8Array())?.[0] ?? null
  const compatible = stringsOf(top('compatible')?.value ?? new Uint8Array()) ?? []

  // Index: node path -> its first value per name, and the child node paths.
  const props = new Map<string, Map<string, Entry>>()
  const children = new Map<string, string[]>()
  for (const e of file.entries) {
    let names = props.get(e.path)
    if (!names) {
      names = new Map()
      props.set(e.path, names)
      if (e.path !== '/') {
        const parent = parentOf(e.path)
        children.set(parent, [...(children.get(parent) ?? []), e.path])
      }
    }
    if (!names.has(e.name)) names.set(e.name, e)
  }
  const nodePaths = [...props.keys()].filter((p) => p !== '/')

  const compatOf = (path: string): string[] => stringsOf(props.get(path)?.get('compatible')?.value ?? new Uint8Array()) ?? []
  const labelsOf = (path: string): string[] =>
    (children.get(path) ?? [])
      .map((child) => stringsOf(props.get(child)?.get('label')?.value ?? new Uint8Array())?.[0])
      .filter((s): s is string => s !== undefined)

  const groups = GROUPS.map((group): SummaryGroup => {
    const lines: string[] = []
    const matched = new Set<string>()
    const add = (line: string) => {
      if (!lines.includes(line)) lines.push(line)
    }

    if (group.id === 'screen') {
      for (const e of file.entries) {
        if (e.name === 'panel-init-sequence') {
          add(`Panel start-up data: ${e.value.length} bytes in ${e.path === '/' ? 'the top level' : segment(e.path)}. Shown as raw bytes, not read.`)
        }
      }
      for (const path of nodePaths) {
        const names = props.get(path)!
        const h = names.get('hactive')
        const v = names.get('vactive')
        if (h && v && h.value.length === 4 && v.value.length === 4) {
          add(`Picture size: ${u32(h.value)} × ${u32(v.value)} pixels`)
        }
      }
    }

    for (const path of nodePaths) {
      const seg = segment(path)
      const compat = compatOf(path)
      if (NOT_A_PART.test(seg.toLowerCase())) continue
      if (!group.match.test([seg, ...compat].join(' ').toLowerCase())) continue
      if (hasMatchedAncestor(path, matched)) continue
      matched.add(path)
      const labels = labelsOf(path)
      const shownLabels = labels.slice(0, LABELS_SHOWN)
      const more = labels.length > LABELS_SHOWN ? ` and ${labels.length - LABELS_SHOWN} more` : ''
      const parts = [seg]
      if (compat.length > 0) parts.push(`(${compat.join(', ')})`)
      let line = parts.join(' ')
      if (shownLabels.length > 0) line += `: ${shownLabels.join(', ')}${more}`
      if (group.id === 'buttons' && labels.length > 0) line = `${seg}: ${labels.length} named inputs (${shownLabels.join(', ')}${more})`
      if (group.id === 'battery') {
        const capacity = props.get(path)?.get('design_capacity')
        if (capacity && capacity.value.length === 4) line += `. Design capacity: ${u32(capacity.value)} (as stored in the file)`
      }
      add(line)
    }

    const shown = lines.slice(0, LINES_SHOWN)
    if (lines.length > LINES_SHOWN) shown.push(`…and ${lines.length - LINES_SHOWN} more`)
    return { id: group.id, title: group.title, found: lines.length > 0, lines: shown }
  })

  return { model, compatible, groups }
}

function segment(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

function parentOf(path: string): string {
  const at = path.lastIndexOf('/')
  return at <= 0 ? '/' : path.slice(0, at)
}

function hasMatchedAncestor(path: string, matched: Set<string>): boolean {
  let p = path
  while (p !== '/') {
    p = parentOf(p)
    if (matched.has(p)) return true
  }
  return false
}

export interface Difference {
  path: string
  name: string
  index: number
  /** added: only in the second file. removed: only in the first. changed: in both, with different values. */
  kind: 'added' | 'removed' | 'changed'
  first: string | null
  second: string | null
  /** True when the only differences are internal numbers that name the same node in both files. */
  internalOnly: boolean
}

export interface Comparison {
  differences: Difference[]
  /** Entries that are the same in both files. */
  same: number
}

const keyOf = (e: Entry) => `${e.path}\u0000${e.name}\u0000${e.index}`

/** Compares two files by entry (node path, name and repeat number), not by bytes. */
export function compareInspections(first: Inspection, second: Inspection): Comparison {
  const firstMap = new Map(first.entries.map((e) => [keyOf(e), e] as const))
  const secondMap = new Map(second.entries.map((e) => [keyOf(e), e] as const))
  const differences: Difference[] = []
  let same = 0

  for (const [key, a] of firstMap) {
    const b = secondMap.get(key)
    if (!b) {
      differences.push({ path: a.path, name: a.name, index: a.index, kind: 'removed', first: a.text, second: null, internalOnly: false })
      continue
    }
    const verdict = valueDifference(a.value, b.value, first.phandles, second.phandles)
    if (verdict === 'same') {
      same++
      continue
    }
    differences.push({
      path: a.path,
      name: a.name,
      index: a.index,
      kind: 'changed',
      first: a.text,
      second: b.text,
      internalOnly: verdict === 'internal'
    })
  }
  for (const [key, b] of secondMap) {
    if (!firstMap.has(key)) {
      differences.push({ path: b.path, name: b.name, index: b.index, kind: 'added', first: null, second: b.text, internalOnly: false })
    }
  }
  return { differences, same }
}

/**
 * 'internal' only when every differing number is an internal reference that names the same node in both files.
 * Anything else, including values that are not whole numbers, counts as 'changed'.
 */
function valueDifference(
  x: Uint8Array,
  y: Uint8Array,
  px: Map<number, string>,
  py: Map<number, string>
): 'same' | 'internal' | 'changed' {
  if (x.length === y.length && x.every((b, i) => b === y[i])) return 'same'
  if (x.length !== y.length || x.length % 4 !== 0) return 'changed'
  for (let i = 0; i < x.length; i += 4) {
    const cx = u32(x, i)
    const cy = u32(y, i)
    if (cx === cy) continue
    const nx = px.get(cx)
    if (nx !== undefined && nx === py.get(cy)) continue
    return 'changed'
  }
  return 'internal'
}

/** The text report for sharing. Names files and values only: no computer paths, card names or ids. */
export function reportText(input: { made: string; files: Inspection[]; comparison: Comparison | null }): string {
  const out: string[] = []
  out.push('RK3326 Studio: hardware file report')
  out.push(`Made: ${input.made}`)
  out.push('This report holds no computer paths, card names or ids.')
  input.files.forEach((file, i) => {
    const summary = summarize(file)
    out.push('')
    out.push(`FILE ${i + 1}: ${file.label}`)
    out.push(`Size: ${file.size} bytes`)
    out.push(`SHA-256: ${file.sha256}`)
    out.push(`Complete: ${file.complete ? 'yes' : 'no, the file is damaged or cut short; only the entries before that are listed'}`)
    out.push(`Model: ${summary.model ?? 'not named'}`)
    out.push(`Hardware names: ${summary.compatible.length > 0 ? summary.compatible.join(', ') : 'none'}`)
    out.push('Summary:')
    for (const group of summary.groups) {
      out.push(`  ${group.title}: ${group.found ? '' : 'unrecognised'}`)
      for (const line of group.lines) out.push(`    ${line}`)
    }
  })
  if (input.comparison && input.files.length === 2) {
    const real = input.comparison.differences.filter((d) => !d.internalOnly)
    const internal = input.comparison.differences.length - real.length
    out.push('')
    out.push(`COMPARISON: file 1 and file 2`)
    out.push(`Entries the same: ${input.comparison.same}`)
    out.push(`Entries that differ: ${real.length}`)
    out.push(`Internal number differences that name the same entry (hidden): ${internal}`)
    for (const d of real) {
      const where = `${d.path} ${d.name}${d.index > 0 ? ` #${d.index + 1}` : ''}`
      if (d.kind === 'added') out.push(`  Only in file 2: ${where} = ${d.second}`)
      else if (d.kind === 'removed') out.push(`  Only in file 1: ${where} = ${d.first}`)
      else out.push(`  Changed: ${where}: ${d.first} -> ${d.second}`)
    }
  }
  input.files.forEach((file, i) => {
    out.push('')
    out.push(`ALL ENTRIES, FILE ${i + 1}: ${file.label}`)
    for (const e of file.entries) {
      out.push(`${e.path} ${e.name}${e.index > 0 ? ` #${e.index + 1}` : ''} = ${e.text}`)
    }
  })
  return out.join('\n') + '\n'
}

/** One line of a file's entries, as the window sees it. Text only. */
export interface ViewRow {
  path: string
  name: string
  index: number
  text: string
}

/** What the window is sent for one loaded file. `handle` is the only way back to it; the window never sends a path. */
export interface FileView {
  handle: string
  label: string
  size: number
  sha256: string
  complete: boolean
  summary: Summary
  rows: ViewRow[]
}

export function viewOf(file: Inspection, handle: string): FileView {
  return {
    handle,
    label: file.label,
    size: file.size,
    sha256: file.sha256,
    complete: file.complete,
    summary: summarize(file),
    rows: file.entries.map((e) => ({ path: e.path, name: e.name, index: e.index, text: e.text }))
  }
}
