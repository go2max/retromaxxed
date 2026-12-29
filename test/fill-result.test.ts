import { describe, expect, it } from 'vitest'
import { fillDoneText, joinRuns, type FillRunResult } from '../src/core/fill-result'

const run = (more: Partial<FillRunResult>): FillRunResult => ({ status: 'done', part: 'rest', copied: 0, skipped: 0, doneEarlier: 0, problems: [], message: '', ...more })

describe('one result for the saves and the rest', () => {
  it('counts both runs', () => {
    const both = joinRuns(run({ part: 'saves', copied: 1 }), run({ copied: 5, skipped: 2, doneEarlier: 3 }))
    expect(fillDoneText(both)).toBe('Done. 6 files copied, 2 files already on the card, 3 files copied earlier.')
  })
  it('a save that was not copied is still there after a good second run, and the text does not just say "Done"', () => {
    const both = joinRuns(run({ part: 'saves', problems: ['gb/Zelda.srm: NOT copied'] }), run({ copied: 5 }))
    expect(both.status).toBe('done')
    expect(both.problems).toEqual(['gb/Zelda.srm: NOT copied'])
    expect(fillDoneText(both)).toMatch(/^Finished, but not everything was copied\. 5 files copied\.$/)
  })
  it('a second run that stops or never answers is not "done"', () => {
    expect(joinRuns(run({ copied: 1 }), run({ status: 'stopped', message: 'Stopped.' }))).toMatchObject({ status: 'stopped', copied: 1, message: 'Stopped.' })
    expect(joinRuns(run({ copied: 1 }), null)).toMatchObject({ status: 'failed', copied: 1 })
  })
})
