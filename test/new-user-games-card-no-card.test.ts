import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// With no card in the reader, the games card screen says what to do next, and that the handheld's card is not needed.
const src = readFileSync(new URL('../src/renderer/src/format/FormatCardScreen.tsx', import.meta.url), 'utf8')

describe('Make a games card with no card in the reader', () => {
  it('tells the person to put a card in, and that the handheld card is not used', () => {
    expect(src).toContain('No card is in the reader. Put in the card you want to make the games card, then press Back and open Make a games card again.')
    expect(src).toContain('Your handheld’s card is not needed, and it is not used.')
  })
  it('keeps the warning about erasing before any choice', () => {
    expect(src).toContain('Formatting erases everything on the card you choose.')
  })
})
