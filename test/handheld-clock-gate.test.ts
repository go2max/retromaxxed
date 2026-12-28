import { describe, expect, it } from 'vitest'
import { CLOCK_WARNING_TEXT, clockTurningOn } from '../src/renderer/src/handheld/text'

// The save that turns the clock on must wait for the backup warning. Only the off-to-on change counts.
describe('the clock save waits for the backup warning', () => {
  it('asks when the choice goes from off to on', () => {
    expect(clockTurningOn({ setClock: false }, { setClock: true })).toBe(true)
  })

  it('does not ask when the choice was already on, or is turned off', () => {
    expect(clockTurningOn({ setClock: true }, { setClock: true })).toBe(false)
    expect(clockTurningOn({ setClock: true }, { setClock: false })).toBe(false)
    expect(clockTurningOn({ setClock: false }, { setClock: false })).toBe(false)
  })

  it('does not ask before the card has been read', () => {
    expect(clockTurningOn(null, { setClock: true })).toBe(false)
    expect(clockTurningOn({ setClock: false }, null)).toBe(false)
  })

  it('the warning names a backup and says nothing has changed yet', () => {
    expect(CLOCK_WARNING_TEXT).toMatch(/backup/i)
    expect(CLOCK_WARNING_TEXT).toMatch(/Nothing has been changed yet/)
  })
})
