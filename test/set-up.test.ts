import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SET_UP_STEPS, setUpStart } from '../src/core/set-up'

const ROOT = join(__dirname, '..')

describe('set up my handheld', () => {
  it('lists the six steps in order', () => {
    expect(SET_UP_STEPS.map((s) => s.id)).toEqual(['backup', 'room', 'system', 'card', 'games', 'model'])
  })

  it('shows no start without a card', () => {
    expect(setUpStart([])).toEqual({ kind: 'no-cards' })
  })

  it('never picks a card for the person, not even when there is only one', () => {
    expect(setUpStart(['a'])).toEqual({ kind: 'pick', driveIds: ['a'] })
    expect(setUpStart(['a', 'b'])).toEqual({ kind: 'pick', driveIds: ['a', 'b'] })
  })

  it('ignores blank and repeated ids', () => {
    expect(setUpStart(['', '  ', 'a', 'a'])).toEqual({ kind: 'pick', driveIds: ['a'] })
  })

  it('adds no channel: the start uses the existing scan and move flow only', () => {
    const app = readFileSync(join(ROOT, 'src/renderer/src/App.tsx'), 'utf8')
    const setup = readFileSync(join(ROOT, 'src/renderer/src/setup/SetUp.tsx'), 'utf8')
    expect(app).toContain('window.studio.scanCard(driveId)')
    // Only the backup place calls (status and the Settings chooser) and the read-only room check.
    const calls = [...setup.matchAll(/window\.studio\.(\w+)\(/g)].map((m) => m[1])
    expect([...new Set(calls)].sort()).toEqual(['backupPlaceChoose', 'backupPlaceStatus', 'backupRoom'])
  })
})
