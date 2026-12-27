/**
 * Reads the top-level "compatible" and "model" values from a DTB
 * (device tree blob: the file that tells the system which hardware it has).
 * Format: https://devicetree-specification.readthedocs.io/en/stable/flattened-format.html
 */

const MAGIC = 0xd00dfeed
const BEGIN_NODE = 1
const END_NODE = 2
const PROP = 3
const NOP = 4

export interface DtbInfo {
  compatible: string[]
  model: string | null
}

/** Returns null when the bytes are not a well-formed DTB. */
export function readDtb(bytes: Uint8Array): DtbInfo | null {
  if (bytes.byteLength < 40) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0) !== MAGIC) return null

  const total = view.getUint32(4)
  const structStart = view.getUint32(8)
  const stringsStart = view.getUint32(12)
  if (total > bytes.byteLength || structStart >= total || stringsStart >= total) return null

  const info: DtbInfo = { compatible: [], model: null }
  let at = structStart
  let depth = 0

  while (at + 4 <= total) {
    const token = view.getUint32(at)
    at += 4
    if (token === NOP) continue
    if (token === BEGIN_NODE) {
      // In the root node, properties always come before child nodes, so we can stop here.
      if (++depth > 1) return info
      const end = bytes.indexOf(0, at)
      if (end < 0 || end >= total) return null
      at = align4(end + 1)
    } else if (token === PROP) {
      if (depth !== 1 || at + 8 > total) return null
      const length = view.getUint32(at)
      const nameAt = stringsStart + view.getUint32(at + 4)
      at += 8
      if (at + length > total || nameAt >= total) return null
      const name = readString(bytes, nameAt, total)
      const value = bytes.subarray(at, at + length)
      if (name === 'compatible') info.compatible = splitStrings(value)
      if (name === 'model') info.model = splitStrings(value)[0] ?? null
      at = align4(at + length)
    } else if (token === END_NODE) {
      return depth === 1 ? info : null
    } else {
      return null
    }
  }
  return null
}

function align4(n: number): number {
  return (n + 3) & ~3
}

function readString(bytes: Uint8Array, start: number, limit: number): string {
  const end = bytes.indexOf(0, start)
  return new TextDecoder().decode(bytes.subarray(start, end < 0 || end > limit ? limit : end))
}

function splitStrings(value: Uint8Array): string[] {
  return new TextDecoder().decode(value).split('\0').filter(Boolean)
}
