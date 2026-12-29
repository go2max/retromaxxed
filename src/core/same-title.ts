/**
 * The same game twice in one console folder, under two names that differ only by a region, revision or version tag
 * (such as "(USA)", "(Rev 1)", "(v1.1)"). Each copy can keep its own save, so starting the other copy looks like a
 * lost save. Pure: the caller passes the names and the save times. Disc numbers are never removed, so a multi-disc
 * set is not a duplicate.
 */

/** Words that may stand alone inside parentheses or brackets and be taken as a tag. Anything else is kept. */
const TAG_WORD = /^(rev\d+|rev|v\d[\d.]*|version\d*|ver\d*|usa|us|europe|eur|eu|japan|jap|jp|world|pal|ntsc|en|english|fr|de|es|it|beta\d*|proto|demo|sample|hack|ps|[a-z]{1,2}\d*)$/i

/** The name without its extension, region/revision/version tags, and spare spaces. Lower case. */
export function titleKey(fileName: string): string {
  let stem = fileName.replace(/\.[^.]+$/, '')
  stem = stem.replace(/\s*[([]([^)\]]*)[)\]]/g, (whole, inner: string) => {
    const joined = inner.replace(/\b(rev|v|ver|version)\s+(\d[\d.]*)/gi, '$1$2')
    const tokens = joined.split(/[\s,&_-]+/).filter((t) => t.length > 0)
    if (tokens.length === 0) return whole
    // Disc, side and disk numbers are part of the game, not a tag.
    if (tokens.some((t) => /^(disc|disk|cd|side)$/i.test(t))) return whole
    return tokens.every((t) => TAG_WORD.test(t)) ? '' : whole
  })
  stem = stem.replace(/\s+(rev|v|ver|version)\s*\d[\d.]*$/i, '')
  return stem.replace(/\s+/g, ' ').trim().toLowerCase()
}

export interface SameTitleEntry {
  fileName: string
  /** Save time in milliseconds, or null when the copy has no save on the card. */
  savedAt: number | null
}

export interface SameTitleGroup {
  key: string
  members: SameTitleEntry[]
}

/** Groups of two or more copies whose names differ only by tags. Only copies with different names are grouped. */
export function groupSameTitles(entries: SameTitleEntry[]): SameTitleGroup[] {
  const byKey = new Map<string, SameTitleEntry[]>()
  for (const e of entries) {
    const key = titleKey(e.fileName)
    byKey.set(key, [...(byKey.get(key) ?? []), e])
  }
  const out: SameTitleGroup[] = []
  for (const [key, members] of byKey) {
    const distinct = new Set(members.map((m) => m.fileName.toLowerCase()))
    if (distinct.size >= 2) out.push({ key, members: [...members].sort((a, b) => a.fileName.localeCompare(b.fileName)) })
  }
  return out.sort((a, b) => a.key.localeCompare(b.key))
}

/** Plain words for one group: what happens, which copy has the newer save, and what can be done. */
export function sameTitleWords(group: SameTitleGroup): { outcome: string; newest: string | null; can: string } {
  const names = group.members.map((m) => m.fileName)
  const saved = group.members.filter((m) => m.savedAt !== null)
  const outcome = `The same game is on this card twice, under two names: ${names.join(' and ')}.`
  if (saved.length === 0) return { outcome: outcome + ' Neither copy has a save yet.', newest: null, can: 'Nothing to do yet.' }
  if (saved.length === 1) {
    return {
      outcome: outcome + ` Only ${saved[0]!.fileName} has a save. Starting the other copy starts from the beginning.`,
      newest: saved[0]!.fileName,
      can: 'Keep the copy with the save in the menu, and hide the other copy. The app does not join or copy saves.'
    }
  }
  const newest = [...saved].sort((a, b) => b.savedAt! - a.savedAt!)[0]!
  return {
    outcome: outcome + ' Both copies have a save, and each keeps its own. Starting the other copy looks like a lost save.',
    newest: newest.fileName,
    can: `The newer save is in ${newest.fileName}. Keep that copy in the menu and hide the other. Nothing is merged, copied or deleted.`
  }
}
