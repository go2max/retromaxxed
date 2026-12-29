import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/**
 * Cards where the person chose "Don't ask for this card": a set of card fingerprints, kept in the app's own data
 * folder on this computer. Never on the card. A damaged file is moved aside with a dated name, never deleted.
 */

const FORMAT = 1

export function parseAsks(text: string | null): Set<string> | null {
  if (text === null) return new Set()
  try {
    const raw = JSON.parse(text) as { format?: unknown; off?: unknown }
    if (raw.format !== FORMAT || !Array.isArray(raw.off)) return null
    const out = new Set<string>()
    for (const item of raw.off) {
      if (typeof item !== 'string' || !/^[0-9a-f]{12}$/.test(item)) return null
      out.add(item)
    }
    return out
  } catch {
    return null
  }
}

export function serialiseAsks(off: ReadonlySet<string>): string {
  return `${JSON.stringify({ format: FORMAT, off: [...off].sort() }, null, 2)}\n`
}

/** Reads the choices. Missing means none. A damaged file is set aside and counts as none. Never throws. */
export async function readAsks(file: string): Promise<Set<string>> {
  const text = await readFile(file, 'utf8').catch(() => null)
  const parsed = parseAsks(text)
  if (parsed !== null) return parsed
  await rename(file, `${file}.damaged-${Date.now()}`).catch(() => undefined)
  return new Set()
}

/** Turns the question off (or back on) for one card. Written to a temporary name, read back, then renamed over the old file. */
export async function setAsk(file: string, fingerprint: string, dontAsk: boolean): Promise<void> {
  if (!/^[0-9a-f]{12}$/.test(fingerprint)) throw new Error('Unknown card')
  const current = await readAsks(file)
  if (dontAsk) current.add(fingerprint)
  else current.delete(fingerprint)
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  const body = serialiseAsks(current)
  await writeFile(temp, body, 'utf8')
  const back = await readFile(temp, 'utf8')
  if (back !== body) throw new Error('The saved choice could not be read back')
  await rename(temp, file)
}
