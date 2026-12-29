import { describe, expect, it } from 'vitest'
import { cardFilesStep } from '../src/core/check-up'
import { BLOCK_DETAIL, BLOCK_SENTENCE, type PartitionCheck } from '../src/core/write-gate'

const check = (verdict: PartitionCheck['verdict'], lines: string[] = []): PartitionCheck => ({
  index: 1,
  label: 'EASYROMS',
  size: 1000,
  verdict,
  headline: 'h',
  lines,
  when: '2026-12-29T00:00:00.000Z',
  direct: true
})

describe('the card file-list step in the check-up', () => {
  it('is "not checked" when the check did not run, never "fine"', () => {
    expect(cardFilesStep(undefined)).toMatchObject({ id: 'card-files', verdict: 'unknown' })
  })

  it('is "fine" for a card with no exFAT partition, and for a healthy card', () => {
    expect(cardFilesStep([])).toMatchObject({ verdict: 'fine' })
    expect(cardFilesStep([check('fine')])).toMatchObject({ verdict: 'fine', sentence: 'No problems found in how this card keeps its files.' })
  })

  it('says "Look at this" with the sentence, a next step on a screen in this app, and the handheld reason', () => {
    const step = cardFilesStep([check('dont-write', ['Space these files and folders use is marked as free. Affected: EASYROMS/gba/Zelda.gba.'])])
    expect(step.verdict).toBe('look')
    expect(step.sentence).toBe(BLOCK_SENTENCE)
    expect(step.action).toBe('Make a full backup on the Backup tab before you change anything on this card.')
    expect(step.details[0]).toBe(BLOCK_DETAIL)
  })

  it('never shows the names of files or folders from the card', () => {
    const step = cardFilesStep([check('dont-write', ['Two names in one folder are the same apart from capital letters. Affected: EASYROMS/gba/Zelda.gba, EASYROMS/gba/ZELDA.gba.'])])
    const text = step.details.join(' ')
    expect(text).not.toContain('Zelda')
    expect(text).not.toContain('EASYROMS')
  })

  it('shows a could-not-check result as unknown, not a block', () => {
    const step = cardFilesStep([check('could-not-check', ["Couldn't check everything. This card has more than 100,000 files."])])
    expect(step).toMatchObject({ verdict: 'unknown', sentence: "Couldn't check this card's file list." })
  })
})
