import { cleanSpec, type FilterSpec } from './game-filter'

/*
 * Saved filters, kept on this computer (not on the card). The file is plain JSON. A file that can't be read is set
 * aside by the caller, never deleted, and the list starts empty. Pure: the file itself is read and written in main.
 */

export const SAVED_FORMAT = 1
export const MAX_SAVED = 50
export const MAX_NAME = 40
const NAME_CONTROL = /[\u0000-\u001f\u007f]/

export interface SavedFilter {
  id: string
  name: string
  spec: FilterSpec
}

export type ParsedSaved = { ok: true; list: SavedFilter[] } | { ok: false }

export type NameCheck = { ok: true; name: string } | { ok: false; reason: string }

/** A name from the window: trimmed, not empty, not too long, no control characters. */
export function cleanSavedName(raw: unknown): NameCheck {
  if (typeof raw !== 'string') return { ok: false, reason: 'Type a name.' }
  const name = raw.trim()
  if (name.length === 0) return { ok: false, reason: 'Type a name.' }
  if ([...name].length > MAX_NAME) return { ok: false, reason: `Use ${MAX_NAME} characters or fewer.` }
  if (NAME_CONTROL.test(name)) return { ok: false, reason: 'Use letters, numbers and spaces.' }
  return { ok: true, name }
}

/** Reads the saved file. Any entry that doesn't check out makes the whole file "not ok", so nothing half-read is used. */
export function parseSaved(text: string): ParsedSaved {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return { ok: false }
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return { ok: false }
  const file = data as Record<string, unknown>
  if (file.format !== SAVED_FORMAT || !Array.isArray(file.filters) || file.filters.length > MAX_SAVED) return { ok: false }
  const list: SavedFilter[] = []
  const ids = new Set<string>()
  for (const item of file.filters) {
    if (typeof item !== 'object' || item === null) return { ok: false }
    const entry = item as Record<string, unknown>
    const name = cleanSavedName(entry.name)
    const spec = cleanSpec(entry.spec)
    if (typeof entry.id !== 'string' || !/^[0-9a-f]{16}$/.test(entry.id) || ids.has(entry.id)) return { ok: false }
    if (!name.ok || !spec.ok) return { ok: false }
    ids.add(entry.id)
    list.push({ id: entry.id, name: name.name, spec: spec.spec })
  }
  return { ok: true, list }
}

export function serialiseSaved(list: SavedFilter[]): string {
  return JSON.stringify({ format: SAVED_FORMAT, filters: list }, null, 2) + '\n'
}
