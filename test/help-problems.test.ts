import { describe, expect, it } from 'vitest'
import { PROBLEM_HELP, PROBLEM_TEXT } from '../src/core/help-problems'
import { readHelpFiles, type HelpEntry } from '../src/core/help'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const DIR = fileURLToPath(new URL('../data/help/', import.meta.url))
const entries: HelpEntry[] = (() => {
  const r = readHelpFiles(readdirSync(DIR).map((name) => ({ name, text: readFileSync(`${DIR}${name}`, 'utf8') })))
  if (!r.ok) throw new Error(r.problems.join('\n'))
  return r.entries
})()

describe('shared problem messages and their help', () => {
  it('every help id points at an entry that exists', () => {
    const ids = new Set(entries.map((e) => e.id))
    for (const [reason, id] of Object.entries(PROBLEM_HELP)) {
      if (id !== null) expect(ids.has(id), `${reason} -> ${id}`).toBe(true)
    }
  })

  it('lists the messages with no help id yet (printed, not failed)', () => {
    const without = Object.keys(PROBLEM_TEXT).filter((r) => PROBLEM_HELP[r as keyof typeof PROBLEM_HELP] === null)
    console.log(`Help: messages without a help id: ${without.join(', ')}`)
    expect(Object.keys(PROBLEM_HELP).sort()).toEqual(Object.keys(PROBLEM_TEXT).sort())
  })
})
