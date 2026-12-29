import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { formatSettings } from '../src/core/handheld'
import { DEFAULT_SETTINGS } from '../src/core/handheld'

// "Do it for me" and "Let me decide" send the same job for the same choices (docs/maintainers/filling-in.md). The way
// is never an input to a job. The only thing it writes is the help= answer line.
const ROOT = fileURLToPath(new URL('../', import.meta.url))
const JOB_FILES = [
  'src/core/backup-restore.ts',
  'src/core/set-up.ts',
  'src/core/card-roles.ts',
  'src/core/games-card-plan.ts',
  'src/core/system-fill.ts',
  'src/core/game-import.ts',
  'src/core/models.ts'
]

describe('the same job both ways', () => {
  it('no job module reads the way or the saved answer', () => {
    for (const file of JOB_FILES) {
      const text = readFileSync(`${ROOT}${file}`, 'utf8')
      expect(text, file).not.toMatch(/currentHelpLevel|parseHelpLevel|readHelpLevelFile|helpLevel\.get|'auto'|'technical'/)
    }
  })

  it('the handheld settings file differs between the ways only in the help= line', () => {
    const now = 1_700_000_000
    const auto = formatSettings(DEFAULT_SETTINGS, false, {}, [], undefined, now, null, 'auto')
    const technical = formatSettings(DEFAULT_SETTINGS, false, {}, [], undefined, now, null, 'technical')
    expect(auto.split('\n').filter((l) => !l.startsWith('help='))).toEqual(technical.split('\n').filter((l) => !l.startsWith('help=')))
    expect(auto).toContain('help=auto')
    expect(technical).toContain('help=technical')
  })

  it('the system choice for the same card is the same both ways (set-up-ipc tests the handler; this is the rule)', () => {
    const src = readFileSync(`${ROOT}src/core/system-fill.ts`, 'utf8')
    expect(src).not.toMatch(/autoFill|level/)
  })
})
