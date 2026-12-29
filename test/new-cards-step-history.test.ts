import { describe, expect, it } from 'vitest'
import { withStepHistory, type NewCardsWork, type SetUpStep } from '../src/main/new-cards'
import type { Drive } from '../src/core/types'

const drive = { id: '/dev/disk4', name: 'USB Reader', size: 16e9, partitions: [], bus: 'usb', removable: true, system: false } as Drive

// A fake set-up: each step gives the answer it is told to give. The hook must see every step and pass the answers on.
function fake(answers: Partial<Record<'copyOld' | 'writeGames' | 'copyLook' | 'measureCard', unknown>>): NewCardsWork {
  const base = {
    layoutOf: async () => 'unknown',
    copyIsGood: async () => true,
    copyOld: async () => answers.copyOld ?? { status: 'done', head: null },
    writeSystem: async () => ({ status: 'done', checked: true, head: null }),
    writeGames: async () => answers.writeGames ?? { status: 'done', checked: true, head: null },
    copyLook: async () => answers.copyLook ?? { status: 'done', notCopied: [] },
    eject: async () => true,
    measureCard: async () => answers.measureCard ?? { status: 'not-measured', reason: 'off' }
  }
  return base as unknown as NewCardsWork
}

const never = { aborted: false } as unknown as AbortSignal
const noop = () => {}

describe('each step of the set-up reaches the history hook', () => {
  it('reports the step, its status and the time it began', async () => {
    const seen: SetUpStep[] = []
    const work = withStepHistory(fake({}), async (s) => {
      seen.push(s)
    })
    await work.copyOld(drive, '/tmp', noop, never)
    await work.writeGames(drive, {} as never, {} as never, noop, never)
    expect(seen.map((s) => [s.step, s.status])).toEqual([
      ['copy-old', 'done'],
      ['write-games', 'done']
    ])
    expect(seen.every((s) => typeof s.startedMs === 'number' && s.problems.length === 0)).toBe(true)
  })

  it('names a failed read-back as a problem', async () => {
    const seen: SetUpStep[] = []
    const work = withStepHistory(fake({ writeGames: { status: 'failed', reason: 'check-mismatch' } }), async (s) => {
      seen.push(s)
    })
    const out = await work.writeGames(drive, {} as never, {} as never, noop, never)
    expect(out).toEqual({ status: 'failed', reason: 'check-mismatch' })
    expect(seen[0]?.problems).toEqual(['The read-back did not match what was written.'])
  })

  it('counts files left out in plain words, with the right noun', async () => {
    const seen: SetUpStep[] = []
    const work = withStepHistory(fake({ writeGames: { status: 'done', games: { notCopied: ['a'], saveNotCopied: [] } } }), async (s) => {
      seen.push(s)
    })
    await work.writeGames(drive, {} as never, {} as never, noop, never)
    expect(seen[0]?.problems).toEqual(['1 file on the card was not copied.'])
  })

  it('does nothing when no hook is given, and a hook that throws never changes the answer', async () => {
    const base = fake({ copyLook: { status: 'done', notCopied: [] } })
    expect(withStepHistory(base)).toBe(base)
    const work = withStepHistory(base, async () => {
      throw new Error('history full')
    })
    expect(await work.copyLook(drive, {} as never, noop, never)).toEqual({ status: 'done', notCopied: [] })
  })
})
