import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import {
  fillIfUntyped,
  formatHelpLevelFile,
  HELP_LEVEL_WORDS,
  HELP_LEVELS,
  parseHelpLevel,
  readHelpLevelFile,
  SUGGESTED_HELP_LEVEL
} from '../src/core/help-level'

const ROOT = join(__dirname, '..')

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? filesUnder(path) : path.endsWith('.ts') || path.endsWith('.tsx') ? [path] : []
  })
}

describe('parseHelpLevel', () => {
  it('keeps the two words', () => {
    expect(HELP_LEVELS).toEqual(['auto', 'technical'])
    expect(parseHelpLevel('auto')).toBe('auto')
    expect(parseHelpLevel('technical')).toBe('technical')
  })

  it('treats anything else as not answered', () => {
    for (const bad of [undefined, null, '', 'AUTO', 'auto ', 'dark', 1, true, { level: 'auto' }, ['auto'], 'toString', '__proto__']) {
      expect(parseHelpLevel(bad)).toBeNull()
    }
  })
})

describe('the saved answer file', () => {
  it('reads back what was written', () => {
    for (const level of HELP_LEVELS) expect(readHelpLevelFile(formatHelpLevelFile(level))).toBe(level)
  })

  it('counts a missing, damaged or unknown file as not answered', () => {
    expect(readHelpLevelFile(null)).toBeNull()
    expect(readHelpLevelFile('')).toBeNull()
    expect(readHelpLevelFile('{not json')).toBeNull()
    expect(readHelpLevelFile('[]')).toBeNull()
    expect(readHelpLevelFile('"auto"')).toBeNull()
    expect(readHelpLevelFile('{"level":"someday"}')).toBeNull()
    expect(readHelpLevelFile('{}')).toBeNull()
  })
})

describe('the two ways', () => {
  it('have a name, a line and a detail each, and the suggested one is a real choice', () => {
    for (const level of HELP_LEVELS) {
      expect(HELP_LEVEL_WORDS[level].name.length).toBeGreaterThan(0)
      expect(HELP_LEVEL_WORDS[level].line.length).toBeGreaterThan(0)
      expect(HELP_LEVEL_WORDS[level].detail).toMatch(/say yes/i)
    }
    expect(HELP_LEVELS).toContain(SUGGESTED_HELP_LEVEL)
  })

  it('are used by no core work except the card settings file: the choice only changes what is asked and shown', () => {
    const coreFiles = filesUnder(join(ROOT, 'src', 'core'))
    const users = coreFiles
      .filter((file) => !file.endsWith(join('core', 'help-level.ts')))
      .filter((file) => /from ['"]\.\/help-level['"]/.test(readFileSync(file, 'utf8')))
    // handheld.ts reads and writes the one "help=" line of the card's settings. Nothing else in core may use the answer.
    const allowed = [join('src', 'core', 'handheld.ts')]
    expect(users.map((file) => relative(ROOT, file)).filter((file) => !allowed.includes(file))).toEqual([])
  })
})

describe('fillIfUntyped', () => {
  it('fills an empty field the person has not typed in', () => {
    expect(fillIfUntyped('', 'ROMS2', false)).toBe('ROMS2')
    expect(fillIfUntyped('   ', 'ROMS2', false)).toBe('ROMS2')
  })

  it('never replaces what the person typed, even when it is empty or differs', () => {
    expect(fillIfUntyped('MyCard', 'ROMS2', true)).toBe('MyCard')
    expect(fillIfUntyped('', 'ROMS2', true)).toBe('')
    expect(fillIfUntyped('Kept', 'ROMS2', false)).toBe('Kept')
  })
})
