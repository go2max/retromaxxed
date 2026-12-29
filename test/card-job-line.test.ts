import { describe, expect, it } from 'vitest'
import { cardJobLine, timeLeftWords, type JobStatusView } from '../src/renderer/src/card-job-line'

const MIN = 60_000
const view = (over: Partial<JobStatusView> = {}): JobStatusView => ({ running: [], outcomes: [], ...over })

describe('card job line in the sidebar', () => {
  it('says what runs, how far, and about how long is left, in plain words', () => {
    const now = 10 * MIN
    // 42 of 100 done in 4 minutes: 4 * 58 / 42 is about 5.5 minutes left.
    const line = cardJobLine(
      view({ running: [{ driveId: 'a', toolId: 'fill-from-folder', done: 42, total: 100, startedAt: now - 4 * MIN, changed: true }] }),
      'a',
      now
    )
    expect(line).toEqual({ text: 'Filling, 42 %, about 6 minutes', state: 'running' })
  })

  it('a reading tool shows no line: only changes are jobs', () => {
    const now = 5 * MIN
    expect(cardJobLine(view({ running: [{ driveId: 'a', toolId: 'card-health', done: 1, total: 2, startedAt: 0, changed: false }] }), 'a', now)).toBeNull()
  })

  it('shows Done or Needs a look until the card is opened, never colour alone', () => {
    expect(cardJobLine(view({ outcomes: [{ driveId: 'a', outcome: 'done' }] }), 'a', 0)?.text).toBe('Done')
    expect(cardJobLine(view({ outcomes: [{ driveId: 'a', outcome: 'needs-look' }] }), 'a', 0)?.text).toBe('Needs a look')
  })

  it('leaves the card alone when nothing runs and nothing is waiting to be seen', () => {
    expect(cardJobLine(view(), 'a', 0)).toBeNull()
    expect(cardJobLine(null, 'a', 0)).toBeNull()
  })

  it('shows no time left until there is something to measure', () => {
    expect(timeLeftWords(0, 0, 100, MIN)).toBeNull()
    expect(timeLeftWords(0, 100, 100, MIN)).toBeNull()
    expect(timeLeftWords(MIN, 90, 100, 2 * MIN)).toBe('less than a minute')
    expect(timeLeftWords(0, 50, 100, MIN)).toBe('about 1 minute')
  })

  it('a card that is not the one running is not given its line', () => {
    const now = 3 * MIN
    const job = view({ running: [{ driveId: 'a', toolId: 'fill-from-folder', done: 1, total: 2, startedAt: 0, changed: true }] })
    expect(cardJobLine(job, 'b', now)).toBeNull()
  })
})
