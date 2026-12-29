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

/** The everyday phrases (test/fixtures/help-phrases.json): each must find its entry among the first three. */
const PHRASES: { phrase: string; id: string }[] = JSON.parse(
  readFileSync(fileURLToPath(new URL('./fixtures/help-phrases.json', import.meta.url)), 'utf8')
)

describe('help search', () => {
  it('has at least 60 everyday phrases', () => {
    expect(PHRASES.length).toBeGreaterThanOrEqual(60)
  })

  it.each(PHRASES)('finds "$phrase" among the first three', ({ phrase, id }) => {
    const top = searchHelp(entries, phrase).slice(0, 3).map((h) => h.entry.id)
    expect(top, `"${phrase}"`).toContain(id)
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
