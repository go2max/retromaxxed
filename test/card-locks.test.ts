import { describe, expect, it } from 'vitest'
import { CardLocks, type ClaimRequest, type CardMode } from '../src/core/card-locks'

// Card ids are drive ids. Two cards, A and B, and two shared things of the app.
const A = 'card-a'
const B = 'card-b'

/** The request a job makes for "one card, in this mode". */
function onCard(job: string, cardId: string, mode: CardMode): ClaimRequest {
  return { job, cards: [{ cardId, mode }] }
}

/** Two jobs on the same card: the first holds it, then the second asks. Expected: allowed or refused. */
const sameCardPairs: Array<[CardMode, CardMode, boolean]> = [
  ['read', 'read', true],
  ['read', 'write', false],
  ['write', 'read', false],
  ['write', 'write', false]
]

describe('card locks: every pair of jobs on the same card', () => {
  for (const [first, second, allowed] of sameCardPairs) {
    it(`${first} then ${second} on one card is ${allowed ? 'allowed' : 'refused'}`, () => {
      const locks = new CardLocks()
      const one = locks.claim(onCard('First job', A, first))
      expect(one.ok).toBe(true)
      const two = locks.claim(onCard('Second job', A, second))
      expect(two.ok).toBe(allowed)
      if (!two.ok) expect(two.blockedBy.map((c) => c.job)).toEqual(['First job'])
    })
  }
})

describe('card locks: every pair of jobs on different cards', () => {
  for (const first of ['read', 'write'] as const) {
    for (const second of ['read', 'write'] as const) {
      it(`${first} on A then ${second} on B is allowed`, () => {
        const locks = new CardLocks()
        expect(locks.claim(onCard('Job on A', A, first)).ok).toBe(true)
        expect(locks.claim(onCard('Job on B', B, second)).ok).toBe(true)
        expect(locks.all().map((c) => c.job)).toEqual(['Job on A', 'Job on B'])
      })
    }
  }
})

describe('card locks: whole app and shared things', () => {
  it('a whole-app claim refuses any card claim, in either order', () => {
    const locks = new CardLocks()
    const whole = locks.claim({ job: 'Whole app job', wholeApp: true })
    expect(whole.ok).toBe(true)
    expect(locks.claim(onCard('Reader', A, 'read')).ok).toBe(false)
    if (whole.ok) whole.release()
    const card = locks.claim(onCard('Reader', A, 'read'))
    expect(card.ok).toBe(true)
    expect(locks.claim({ job: 'Whole app job', wholeApp: true }).ok).toBe(false)
  })

  it('two shared things with the same name clash; different names do not', () => {
    const locks = new CardLocks()
    expect(locks.claim({ job: 'Backup', shared: ['backup-place'] }).ok).toBe(true)
    expect(locks.claim({ job: 'Copy to place', shared: ['backup-place'] }).ok).toBe(false)
    expect(locks.claim({ job: 'Vault of A', shared: ['vault:card-a'] }).ok).toBe(true)
  })

  it('a card job and a shared-thing job on different cards both run', () => {
    const locks = new CardLocks()
    expect(locks.claim({ job: 'Backup', shared: ['backup-place'] }).ok).toBe(true)
    expect(locks.claim({ job: 'Speed test on A', cards: [{ cardId: A, mode: 'read' }] }).ok).toBe(true)
  })
})

describe('card locks: all or nothing, and the names of who holds what', () => {
  it('a refused multi-card claim takes none of its cards', () => {
    const locks = new CardLocks()
    expect(locks.claim(onCard('Holder of B', B, 'write')).ok).toBe(true)
    const both = locks.claim({ job: 'Fill A from B', cards: [{ cardId: A, mode: 'write' }, { cardId: B, mode: 'read' }] })
    expect(both.ok).toBe(false)
    // A was not taken by the refused claim, so a plain claim on A still works.
    expect(locks.claim(onCard('Only A', A, 'write')).ok).toBe(true)
  })

  it('reports the job name and the card for the window', () => {
    const locks = new CardLocks()
    locks.claim({ job: 'Fill the travel card', cards: [{ cardId: A, mode: 'write' }] })
    expect(locks.onCard(A).map((c) => c.job)).toEqual(['Fill the travel card'])
    expect(locks.onCard(B)).toEqual([])
  })

  it('merges a card listed twice: write wins', () => {
    const locks = new CardLocks()
    const got = locks.claim({ job: 'Twice', cards: [{ cardId: A, mode: 'read' }, { cardId: A, mode: 'write' }] })
    expect(got.ok && got.claim.cards).toEqual([{ cardId: A, mode: 'write' }])
    expect(locks.claim(onCard('Reader', A, 'read')).ok).toBe(false)
  })

  it('release frees the card, and calling release twice is safe', () => {
    const locks = new CardLocks()
    const first = locks.claim(onCard('Writer', A, 'write'))
    if (!first.ok) throw new Error('first claim should work')
    first.release()
    first.release()
    expect(locks.busy()).toBe(false)
    expect(locks.claim(onCard('Writer again', A, 'write')).ok).toBe(true)
  })

  it('a release of an old claim does not free a newer claim on the same card', () => {
    const locks = new CardLocks()
    const old = locks.claim(onCard('Old', A, 'write'))
    if (!old.ok) throw new Error('old claim should work')
    old.release()
    const newer = locks.claim(onCard('New', A, 'write'))
    if (!newer.ok) throw new Error('new claim should work')
    old.release()
    expect(locks.onCard(A).map((c) => c.job)).toEqual(['New'])
  })

  it('blockersFor reports the clash and takes nothing', () => {
    const locks = new CardLocks()
    locks.claim(onCard('Writer', A, 'write'))
    expect(locks.blockersFor(onCard('Reader', A, 'read')).map((c) => c.job)).toEqual(['Writer'])
    expect(locks.blockersFor(onCard('Reader', B, 'read'))).toEqual([])
    expect(locks.all()).toHaveLength(1)
  })

  it('refuses a claim that names nothing, a blank job name or a bad mode', () => {
    const locks = new CardLocks()
    expect(() => locks.claim({ job: 'Nothing' })).toThrow()
    expect(() => locks.claim({ job: '  ', cards: [{ cardId: A, mode: 'read' }] })).toThrow()
    expect(() => locks.claim({ job: 'Bad', cards: [{ cardId: A, mode: 'delete' as CardMode }] })).toThrow()
    expect(() => locks.claim({ job: 'No id', cards: [{ cardId: '', mode: 'read' }] })).toThrow()
  })
})

describe('card locks: a job that stops or is pulled releases only its own card', () => {
  it('releasing the job on A leaves the job on B running', () => {
    const locks = new CardLocks()
    const onA = locks.claim(onCard('Fill A', A, 'write'))
    const onB = locks.claim(onCard('Fill B', B, 'write'))
    if (!onA.ok || !onB.ok) throw new Error('both claims should work')
    onA.release()
    expect(locks.all().map((c) => c.job)).toEqual(['Fill B'])
    expect(locks.onCard(B).map((c) => c.job)).toEqual(['Fill B'])
  })
})
