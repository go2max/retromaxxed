import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { readHelpFiles, type HelpEntry } from '../src/core/help'
import { atoZ, editDistance, helpForPage, linkedFrom, searchHelp, topicsByKind } from '../src/core/help-search'

const DIR = fileURLToPath(new URL('../data/help/', import.meta.url))

function loadEntries(): HelpEntry[] {
  const files = readdirSync(DIR)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => ({ name, text: readFileSync(`${DIR}${name}`, 'utf8') }))
  const result = readHelpFiles(files)
  if (!result.ok) throw new Error(result.problems.join('\n'))
  return result.entries
}

const entries = loadEntries()

/** Search phrases and the entry each should find first. Grows with the texts; each line is one everyday phrase. */
const PHRASES: [string, string][] = [
  ['sd card', 'sd-card'],
  ['memory card', 'sd-card'],
  ['micro sd', 'sd-card'],
  ['sd cad', 'sd-card'],
  ['save state', 'save-state'],
  ['savestate', 'save-state'],
  ['quick save', 'save-state'],
  ['black screen', 'black-screen'],
  ['blak scren', 'black-screen'],
  ['screen is black', 'black-screen'],
  ['operating system', 'system'],
  ['how do i add games', 'copy-games'],
  ['put games on the card', 'copy-games'],
  ['install games', 'copy-games']
]

describe('help search', () => {
  it.each(PHRASES)('finds the right entry for "%s"', (phrase, id) => {
    const hits = searchHelp(entries, phrase)
    expect(hits.length, `no result for "${phrase}"`).toBeGreaterThan(0)
    expect(hits[0]?.entry.id).toBe(id)
  })

  it('returns nothing for an empty search', () => {
    expect(searchHelp(entries, '   ')).toEqual([])
  })

  it('returns nothing for a word that means nothing here', () => {
    expect(searchHelp(entries, 'zzqxw')).toEqual([])
  })

  it('ranks a title match above a match in the body', () => {
    const hits = searchHelp(entries, 'card')
    expect(hits.length).toBeGreaterThan(0)
    expect(hits[0]?.entry.id).toBe('sd-card')
  })

  it('allows one letter of typing error in a longer word and none in a short one', () => {
    expect(editDistance('black', 'blak', 1)).toBe(1)
    expect(editDistance('card', 'cad', 0)).toBeGreaterThan(0)
  })

  it('groups by kind and by first letter, with nothing lost', () => {
    const kinds = topicsByKind(entries)
    expect(kinds.reduce((n, k) => n + k.entries.length, 0)).toBe(entries.length)
    const letters = atoZ(entries)
    expect(letters.reduce((n, l) => n + l.entries.length, 0)).toBe(entries.length)
  })

  it('finds the entry for a page and the entries that link to it', () => {
    expect(helpForPage(entries, 'black-screen')?.id).toBe('black-screen')
    expect(helpForPage(entries, 'no-such-page')).toBeNull()
    expect(linkedFrom(entries, 'sd-card').length).toBeGreaterThan(0)
  })
})
