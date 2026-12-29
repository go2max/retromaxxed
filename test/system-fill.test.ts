import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { decideSystemFill, PRACTICE_BOARD } from '../src/core/system-fill'
import type { SystemSuggestion } from '../src/core/systems'
import { newMoveState, readMoveState, viewOf, type OldCardRecord } from '../src/main/move-state'
import type { CardReport } from '../src/core/types'

const ROOT = join(__dirname, '..')
const NOW = new Date('2026-12-29T10:00:00Z')

/** A suggestion as suggestSystems gives it. Only the fields the rule reads are real. */
function suggestion(id: string, status: 'tested' | 'beta' | 'untested', confirmed = true): SystemSuggestion {
  return {
    system: { id, name: `System ${id}` } as SystemSuggestion['system'],
    reason: `System ${id} lists this board as ${status}.`,
    boards: [{ board: 'R36S-V12 2023-08-18 Panel 4', group: 'clone', status }],
    confirmed
  }
}

const ONE_TESTED = [suggestion('alpha', 'tested')]
const BASE = { autoFill: true, board: 'Panel 4', systemId: null, filledFrom: null, suggestions: ONE_TESTED }

describe('decideSystemFill: when the app fills in', () => {
  it('fills in the one confirmed, tested system for a known board in "Do it for me"', () => {
    expect(decideSystemFill(BASE)).toEqual({ clear: false, fill: { systemId: 'alpha', board: 'Panel 4' } })
  })

  it('gives no value when the board is unknown', () => {
    expect(decideSystemFill({ ...BASE, board: null })).toEqual({ clear: false, fill: null })
    expect(decideSystemFill({ ...BASE, board: '   ' })).toEqual({ clear: false, fill: null })
  })

  it('gives no value when two systems list the board (never a guess)', () => {
    const two = [suggestion('alpha', 'tested'), suggestion('beta-sys', 'tested')]
    expect(decideSystemFill({ ...BASE, suggestions: two })).toEqual({ clear: false, fill: null })
  })

  it('fills in the one tested system even when another lists the board as untested', () => {
    const mixed = [suggestion('alpha', 'tested'), suggestion('omega', 'untested')]
    expect(decideSystemFill({ ...BASE, suggestions: mixed })).toEqual({ clear: false, fill: { systemId: 'alpha', board: 'Panel 4' } })
  })

  it('gives no value when the only match is untested, or not confirmed', () => {
    expect(decideSystemFill({ ...BASE, suggestions: [suggestion('alpha', 'untested')] })).toEqual({ clear: false, fill: null })
    expect(decideSystemFill({ ...BASE, suggestions: [suggestion('alpha', 'tested', false)] })).toEqual({ clear: false, fill: null })
  })

  it('fills in nothing in "Let me decide", and nothing before the answer', () => {
    expect(decideSystemFill({ ...BASE, autoFill: false })).toEqual({ clear: false, fill: null })
    expect(decideSystemFill({ ...BASE, autoFill: false })).toEqual({ clear: false, fill: null })
  })

  it('gives no value when there are no suggestions at all', () => {
    expect(decideSystemFill({ ...BASE, suggestions: [] })).toEqual({ clear: false, fill: null })
  })
})

describe('decideSystemFill: a choice the person made is kept', () => {
  it('never replaces a choice the person made, even when the board differs', () => {
    expect(decideSystemFill({ ...BASE, systemId: 'gamma', filledFrom: null })).toEqual({ clear: false, fill: null })
    expect(decideSystemFill({ ...BASE, systemId: 'gamma', filledFrom: null, board: 'Other board' })).toEqual({ clear: false, fill: null })
  })

  it('keeps a filled-in choice while the board is the same', () => {
    expect(decideSystemFill({ ...BASE, systemId: 'alpha', filledFrom: 'Panel 4' })).toEqual({ clear: false, fill: null })
  })
})

describe('decideSystemFill: a changed card resets a filled-in choice', () => {
  it('clears a filled-in choice when the board changes, and fills in the new card when it is clear', () => {
    const next = [suggestion('delta', 'tested')]
    expect(decideSystemFill({ ...BASE, systemId: 'alpha', filledFrom: 'Panel 4', board: 'Panel 9', suggestions: next })).toEqual({
      clear: true,
      fill: { systemId: 'delta', board: 'Panel 9' }
    })
  })

  it('clears and asks when the new card has no board, or two systems that fit', () => {
    expect(decideSystemFill({ ...BASE, systemId: 'alpha', filledFrom: 'Panel 4', board: null })).toEqual({ clear: true, fill: null })
    const two = [suggestion('delta', 'tested'), suggestion('epsilon', 'tested')]
    expect(decideSystemFill({ ...BASE, systemId: 'alpha', filledFrom: 'Panel 4', board: 'Panel 9', suggestions: two })).toEqual({
      clear: true,
      fill: null
    })
  })

  it('clears a filled-in choice in "Let me decide" too, because it no longer fits the card', () => {
    expect(decideSystemFill({ ...BASE, autoFill: false, systemId: 'alpha', filledFrom: 'Panel 4', board: 'Panel 9' })).toEqual({
      clear: true,
      fill: null
    })
  })
})

describe('saved flow: the filled-in board', () => {
  const oldCard = { id: 'sample', name: 'Sample card', size: 1, partitions: [], identity: {}, screenKeys: [], board: null, report: {} as CardReport } as unknown as OldCardRecord

  it('reads a flow saved before the field existed as "chosen by the person"', () => {
    const raw = JSON.parse(JSON.stringify(newMoveState(false, oldCard, NOW))) as Record<string, unknown>
    delete raw.systemFrom
    expect(readMoveState(raw)!.systemFrom).toBeNull()
  })

  it('treats a damaged value as "chosen by the person" without failing the whole flow', () => {
    const raw = JSON.parse(JSON.stringify(newMoveState(false, oldCard, NOW))) as Record<string, unknown>
    raw.systemFrom = 42
    const read = readMoveState(raw)
    expect(read).not.toBeNull()
    expect(read!.systemFrom).toBeNull()
  })

  it('shows the filled-in board to the window', () => {
    const state = { ...newMoveState(false, oldCard, NOW), systemId: 'alpha', systemFrom: 'Panel 4' }
    expect(viewOf(state, false, false, true).systemFrom).toBe('Panel 4')
    expect(viewOf(newMoveState(false, oldCard, NOW), false, false, true).systemFrom).toBeNull()
  })
})

describe('the main process decides the fill (the window sends only the card id)', () => {
  const moveMain = readFileSync(join(ROOT, 'src/main/move.ts'), 'utf8')

  it('the fill handler takes the card id and nothing else from the window', () => {
    const start = moveMain.indexOf("ipcMain.handle('move:fill-system'")
    expect(start).toBeGreaterThan(-1)
    const end = moveMain.indexOf('// Only the release page', start)
    const body = moveMain.slice(start, end)
    expect(body.startsWith("ipcMain.handle('move:fill-system', async (_e, driveId: unknown)")).toBe(true)
    expect(body).not.toMatch(/systemId:\s*unknown|\(_e,\s*\w+,\s*\w+/)
    expect(body).toContain('decideSystemFill({')
    expect(body).toContain("autoFill: currentHelpLevel() === 'auto'")
  })

  it('the window asks for the fill only in "Do it for me"', () => {
    const step = readFileSync(join(ROOT, 'src/renderer/src/move/StepSystem.tsx'), 'utf8')
    expect(step).toContain("level !== 'auto'")
    expect(step).toContain('move\n      .fillSystem(driveId)')
  })
})

describe('the practice board', () => {
  it('is used only for the practice card, in the one place that gives boards', () => {
    const moveMain = readFileSync(join(ROOT, 'src/main/move.ts'), 'utf8')
    const uses = moveMain.split('\n').filter((line) => line.includes('PRACTICE_BOARD'))
    expect(uses).toHaveLength(2)
    expect(uses.some((line) => line.includes('practice ? PRACTICE_BOARD : '))).toBe(true)
    expect(uses.some((line) => line.includes("import { decideSystemFill, PRACTICE_BOARD }"))).toBe(true)
  })

  it('is a real board name, so a practice run can show the filled-in layout', () => {
    expect(PRACTICE_BOARD).toBe('R36S-V12 2023-08-18 Panel 4')
  })
})
