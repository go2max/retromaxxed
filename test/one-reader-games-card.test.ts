import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NO_SYSTEM_CARD } from '../src/renderer/src/format/FormatCardScreen'

// Most people have one card reader: the handheld's card is out while the new card is in. These are the places that
// made that a dead end once (found on a Mac with one reader).
const read = (path: string): string => readFileSync(join(__dirname, '..', path), 'utf8').replace(/\r\n/g, '\n')
const app = read('src/renderer/src/App.tsx')
const report = read('src/renderer/src/Report.tsx')
const format = read('src/renderer/src/format/FormatCardScreen.tsx')

describe('making and filling a games card with one reader', () => {
  it('the page opens from the start, without the handheld\'s card', () => {
    expect(app).toMatch(/<Welcome[\s\S]{0,80}onFormat=\{\(\) => setFormatting\(NO_SYSTEM_CARD\)\}/)
    // Not a drive name of any system, so no card can be taken for the handheld's card by accident.
    expect(NO_SYSTEM_CARD).not.toMatch(/^(\/dev\/|\\\\|disk|\d)/)
  })
  it('a card that isn\'t a system card is never passed on as the system card', () => {
    expect(app).toContain("report.system.family === 'arkos-family' ? report.driveId : NO_SYSTEM_CARD")
  })
  it('the list is read again when a card is swapped, but not while one is being formatted', () => {
    expect(format).toContain('[systemDriveId, cardsKey, phase]')
    expect(format).toContain("if (phase !== 'pick') return")
  })
  it('a card taken out takes its tick and typed name with it', () => {
    expect(format).toMatch(/next\.cards\.some\(\(c\) => c\.id === current\)\) return current\n\s+setSure\(false\)\n\s+setTyped\(''\)/)
  })
  it('"Fill this card" opens the card that was made, not the one the page came from', () => {
    expect(format).toContain('onFill(chosen)')
    expect(format).not.toContain('studio:open-tab')
    expect(app).toContain("startTool={toolFor?.driveId === report.driveId ? toolFor.tool : null}")
  })
  it('an empty or games card offers filling on its own page', () => {
    expect(report).toContain("setToolRequest({ id: 'fill-from-folder' })")
  })
})
