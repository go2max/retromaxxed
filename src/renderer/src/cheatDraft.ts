import type { CheatCode, CheatListRef } from '../../core/types'

/** A cheat file holds at most this many codes. Matches the limit the save step enforces. */
export const MAX_DRAFT_CODES = 2000
/** Codes shown per public list before "Show all". */
export const LIST_CODE_LIMIT = 100

/** Whether two sets of codes are the same, in the same order. */
export function sameCodes(a: CheatCode[], b: CheatCode[]): boolean {
  return a.length === b.length && a.every((c, i) => c.code === b[i]!.code && c.description === b[i]!.description && c.enabled === b[i]!.enabled)
}

/** Whether a code is already in the list. Compared as stored, so the same code in another form still counts as new. */
export function hasCode(codes: CheatCode[], code: string): boolean {
  return codes.some((c) => c.code === code)
}

/** Codes whose description or code contains the search text. Ignores case and surrounding spaces. */
export function filterCodes<T extends { description: string; code: string }>(codes: T[], query: string): T[] {
  const q = query.trim().toLowerCase()
  if (q === '') return codes
  return codes.filter((c) => c.description.toLowerCase().includes(q) || c.code.toLowerCase().includes(q))
}

/** The public lists grouped by device, in the order they first appear. "General" is for lists with no device. */
export function groupLists(lists: CheatListRef[]): { label: string; lists: { ref: CheatListRef; index: number }[] }[] {
  const groups = new Map<string, { label: string; lists: { ref: CheatListRef; index: number }[] }>()
  lists.forEach((ref, index) => {
    const label = ref.device ?? 'General'
    let group = groups.get(label)
    if (!group) {
      group = { label, lists: [] }
      groups.set(label, group)
    }
    group.lists.push({ ref, index })
  })
  return [...groups.values()]
}
