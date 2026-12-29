/**
 * Reads the top-level "compatible" and "model" values from a DTB
 * (device tree blob: the file that tells the system which hardware it has),
 * and the SHA-256 of the screen's "panel-init-sequence" value, which names the screen.
 * Format: https://devicetree-specification.readthedocs.io/en/stable/flattened-format.html
 *
 * Damaged input never throws, never loops forever, and never allocates memory based on lengths in the file.
 */
import { createHash } from 'node:crypto'

const MAGIC = 0xd00dfeed
const BEGIN_NODE = 1
const END_NODE = 2
const PROP = 3
const NOP = 4

/** Deepest node nesting we follow. Real trees are a few levels deep. */
const MAX_DEPTH = 64
/** Longest node or property name we read. Real names are far shorter. Stops a damaged file from making us scan far. */
const MAX_NAME_BYTES = 1024
const SCREEN_PROPERTY = 'panel-init-sequence'

export interface DtbInfo {
  compatible: string[]
  model: string | null
  /** SHA-256 (hex) of the raw "panel-init-sequence" value. Null when there is none, or when copies disagree. */
  screenKey: string | null
}

/**
 * Returns null when the bytes are not a DTB, or when the file is damaged at its top level.
 * When the top level is fine but something inside a child node is damaged, returns what the top level
 * holds, with screenKey null.
 */
export function readDtb(bytes: Uint8Array): DtbInfo | null {
  if (bytes.byteLength < 40) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0) !== MAGIC) return null

  const total = view.getUint32(4)
  const structStart = view.getUint32(8)
  const stringsStart = view.getUint32(12)
  if (total > bytes.byteLength || structStart >= total || stringsStart >= total) return null

  let compatible: string[] = []
  let model: string | null = null
  let screenHash: string | null = null
  let screenConflict = false
  /** Becomes true once a child node starts. Before that the top level is still being read, so damage there is fatal. */
  let topLevelDone = false
  let depth = 0
  let at = structStart

  const damaged = (): DtbInfo | null =>
    topLevelDone ? { compatible, model, screenKey: null } : null

  while (at + 4 <= total) {
    const token = view.getUint32(at)
    at += 4
    if (token === NOP) continue

    if (token === BEGIN_NODE) {
      if (depth === 1) topLevelDone = true
      if (++depth > MAX_DEPTH) return damaged()
      const end = findNul(bytes, at, total)
      if (end < 0) return damaged()
      at = align4(end + 1)
    } else if (token === PROP) {
      if (depth < 1 || at + 8 > total) return damaged()
      const length = view.getUint32(at)
      const nameOffset = view.getUint32(at + 4)
      at += 8
      if (length > total - at) return damaged()
      const nameAt = stringsStart + nameOffset
      if (nameAt >= total) return damaged()
      const nameEnd = findNul(bytes, nameAt, total)
      if (nameEnd < 0) return damaged()
      const name = new TextDecoder().decode(bytes.subarray(nameAt, nameEnd))
      const value = bytes.subarray(at, at + length)

      if (depth === 1) {
        if (name === 'compatible') compatible = splitStrings(value)
        if (name === 'model') model = splitStrings(value)[0] ?? null
      }
      if (name === SCREEN_PROPERTY) {
        const hash = createHash('sha256').update(value).digest('hex')
        if (screenHash === null) screenHash = hash
        else if (hash !== screenHash) screenConflict = true
      }
      at = align4(at + length)
    } else if (token === END_NODE) {
      if (depth < 1) return damaged()
      if (--depth === 0) return { compatible, model, screenKey: screenConflict ? null : screenHash }
    } else {
      return damaged()
    }
  }
  // The file ended before the top-level node was closed.
  return damaged()
}

function align4(n: number): number {
  return (n + 3) & ~3
}

/** Index of the first zero byte in [from, limit), looking no further than MAX_NAME_BYTES. -1 when there is none. */
function findNul(bytes: Uint8Array, from: number, limit: number): number {
  const stop = Math.min(limit, from + MAX_NAME_BYTES)
  for (let i = from; i < stop; i++) if (bytes[i] === 0) return i
  return -1
}

function splitStrings(value: Uint8Array): string[] {
  return new TextDecoder().decode(value).split('\0').filter(Boolean)
}

/** One property of a DTB node. `path` is the node path, such as "/" or "/joypad"; `index` numbers repeated names in a node. */
export interface DtbProperty {
  path: string
  name: string
  index: number
  value: Uint8Array
}

/** Most properties we will list from one file. Real hardware files have a few hundred. */
const MAX_PROPERTIES = 20000

/**
 * Lists every property of a DTB with its node path, with the same bounds as readDtb.
 * `complete` is false when the file was damaged or too large to read in full; the properties read so far are still returned.
 * Returns null when the bytes are not a DTB.
 */
export function walkDtb(bytes: Uint8Array): { properties: DtbProperty[]; complete: boolean } | null {
  if (bytes.byteLength < 40) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0) !== MAGIC) return null
  const total = view.getUint32(4)
  const structStart = view.getUint32(8)
  const stringsStart = view.getUint32(12)
  if (total > bytes.byteLength || structStart >= total || stringsStart >= total) return null

  const properties: DtbProperty[] = []
  const names: string[] = []
  /** One counter per open node, so a repeated name is numbered within its own node. */
  const countStack: Map<string, number>[] = [new Map()]
  let at = structStart
  let complete = false
  const pathOf = () => (names.length === 0 ? '/' : '/' + names.slice(1).join('/'))

  while (at + 4 <= total) {
    const token = view.getUint32(at)
    at += 4
    if (token === NOP) continue
    if (token === BEGIN_NODE) {
      if (names.length >= MAX_DEPTH) return { properties, complete: false }
      const end = findNul(bytes, at, total)
      if (end < 0) return { properties, complete: false }
      // The root node's name is empty, so its children are named by their own segments.
      const name = new TextDecoder().decode(bytes.subarray(at, end))
      names.push(name)
      countStack.push(new Map())
      at = align4(end + 1)
    } else if (token === PROP) {
      if (names.length < 1 || at + 8 > total) return { properties, complete: false }
      const length = view.getUint32(at)
      const nameOffset = view.getUint32(at + 4)
      at += 8
      if (length > total - at) return { properties, complete: false }
      const nameAt = stringsStart + nameOffset
      if (nameAt >= total) return { properties, complete: false }
      const nameEnd = findNul(bytes, nameAt, total)
      if (nameEnd < 0) return { properties, complete: false }
      if (properties.length >= MAX_PROPERTIES) return { properties, complete: false }
      const name = new TextDecoder().decode(bytes.subarray(nameAt, nameEnd))
      const path = pathOf()
      const counts = countStack[countStack.length - 1]!
      const index = counts.get(name) ?? 0
      counts.set(name, index + 1)
      properties.push({ path, name, index, value: bytes.subarray(at, at + length) })
      at = align4(at + length)
    } else if (token === END_NODE) {
      if (names.length < 1) return { properties, complete: false }
      names.pop()
      countStack.pop()
      if (names.length === 0) {
        complete = true
        break
      }
    } else {
      return { properties, complete: false }
    }
  }
  return { properties, complete }
}
