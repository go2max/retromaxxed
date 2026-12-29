import { describe, expect, it } from 'vitest'
import { emulatorFill, type EmulatorChoice } from '../src/core/game-fill'

const choices: EmulatorChoice[] = [
  { emulator: 'retroarch', core: 'mgba' },
  { emulator: 'gpsp', core: null }
]

describe('emulatorFill', () => {
  it('can tell: a console with a list fills its usual choice, with the reason', () => {
    const fill = emulatorFill({ consoleFolder: 'gba', choices, gameChoice: null, discVerdict: null, discReasons: [] })
    expect(fill.kind).toBe('filled')
    if (fill.kind === 'filled') {
      expect(fill.value.core).toBe('mgba')
      expect(fill.reason).toContain('The usual choice for gba')
    }
  })

  it('a disc that fails the check is reported first, and no other emulator is suggested', () => {
    const fill = emulatorFill({
      consoleFolder: 'psx',
      choices,
      gameChoice: null,
      discVerdict: 'wont-start',
      discReasons: ['The disc image is cut off.']
    })
    expect(fill.kind).toBe('problem')
    if (fill.kind === 'problem') {
      expect(fill.text).toContain('The disc image is cut off.')
      expect(fill.text).toContain('none is suggested')
    }
  })

  it('a disc that would open the memory card screen is also reported first', () => {
    expect(emulatorFill({ consoleFolder: 'psx', choices, gameChoice: null, discVerdict: 'likely-menu', discReasons: [] }).kind).toBe('problem')
  })

  it("can't tell: the disc is unchecked, so the usual choice says so", () => {
    const fill = emulatorFill({ consoleFolder: 'psx', choices, gameChoice: null, discVerdict: 'cannot-tell', discReasons: [] })
    expect(fill.kind).toBe('filled')
    if (fill.kind === 'filled') expect(fill.reason).toContain('could not be checked')
  })

  it("the person's (game's) own choice is kept, never replaced", () => {
    const fill = emulatorFill({
      consoleFolder: 'gba',
      choices,
      gameChoice: { emulator: 'gpsp', core: null },
      discVerdict: null,
      discReasons: []
    })
    expect(fill.kind).toBe('kept')
    if (fill.kind === 'kept') expect(fill.value.emulator).toBe('gpsp')
  })

  it('a console with no list in the data is left as it is', () => {
    expect(emulatorFill({ consoleFolder: 'advision', choices: [], gameChoice: null, discVerdict: null, discReasons: [] }).kind).toBe('leave')
  })
})
