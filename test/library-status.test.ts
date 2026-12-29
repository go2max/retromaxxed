import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { REASONS, THANKS_TEXT } from '../library/robot/src/check'
import {
  admit, buildStatus, canMove, canResend, holders, move, positions, publicLine, sentence, serializeStatus, SPLIT_LIMIT_BYTES,
  start, type Rec, type Status
} from '../library/robot/src/status'

/* Pure tests for the submission status: the allowed moves, who holds a save, queue order, the sentences and the size. */

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const DAY = '2026-12-28'
const rec = (save: string, status: Status, issue?: number, extra: Partial<Rec> = {}): Rec => ({ save, kind: 'save', status, issue, ...extra })
const noIndex = { items: [] }
const noRemoved = { removed: [] }

describe('status: the allowed moves', () => {
  it('accepted never goes back to waiting or to checking', () => {
    expect(canMove('accepted', 'waiting')).toBe(false)
    expect(canMove('accepted', 'checking')).toBe(false)
    expect(canMove('accepted', 'denied')).toBe(false)
  })

  it('removed is only reached from accepted, and nothing leaves removed', () => {
    const from: Status[] = ['waiting', 'checking', 'needs-person', 'denied', 'removed']
    for (const f of from) expect(canMove(f, 'removed')).toBe(false)
    expect(canMove('accepted', 'removed')).toBe(true)
    expect(canMove('removed', 'accepted')).toBe(false)
  })

  it('a denied record never moves: a new file or a new try is a new issue', () => {
    expect(canMove('denied', 'checking')).toBe(false)
    expect(canMove('denied', 'waiting')).toBe(false)
  })

  it('move() refuses a forbidden move and a missing detail, and sets the right fields', () => {
    const save = sha('a')
    const r = rec(save, 'accepted', 3, { item: 'abcdef0123456789' })
    expect(move(r, 'waiting', { day: DAY })).toMatchObject({ ok: false })
    expect(move(rec(save, 'checking', 3), 'denied', { day: DAY })).toMatchObject({ ok: false }) // no reason
    expect(move(rec(save, 'checking', 3), 'accepted', { day: DAY })).toMatchObject({ ok: false }) // no item
    expect(move(rec(save, 'checking', 3), 'waiting', { day: 'yesterday' })).toMatchObject({ ok: false })
    const denied = move(rec(save, 'checking', 3), 'denied', { day: DAY, reason: 'limit-day' })
    expect(denied).toMatchObject({ ok: true, rec: { status: 'denied', reason: 'limit-day', resend: true, day: DAY, issue: 3 } })
    const flagged = move(rec(save, 'checking', 3), 'denied', { day: DAY, reason: 'flagged' })
    expect(flagged).toMatchObject({ ok: true, rec: { status: 'denied', reason: 'flagged', resend: false } })
    expect(move(rec(save, 'checking', 3), 'accepted', { day: DAY, item: 'abcdef0123456789' })).toMatchObject({ ok: true, rec: { status: 'accepted', item: 'abcdef0123456789' } })
  })

  it('only a reason in the save itself blocks it; nothing one person wrote around it can', () => {
    for (const code of ['form', 'attachment', 'download', 'age', 'limit-person', 'limit-day', 'limit-total', 'paused', 'consent',
      'link', 'names', 'console', 'json', 'kind', 'notsave', 'game', 'bios', 'psp', 'checksum'] as const) expect(canResend(code), code).toBe(true)
    for (const code of ['flagged', 'size', 'program', 'archive', 'removed'] as const) expect(canResend(code), code).toBe(false)
  })

  it('start() opens a save as being checked, and refuses a bad identity or issue number', () => {
    expect(start(sha('x'), 'save', 4, DAY)).toMatchObject({ ok: true, rec: { status: 'checking', issue: 4 } })
    expect(start('not-a-hash', 'save', 4, DAY)).toMatchObject({ ok: false })
    expect(start(sha('x'), 'save', 0, DAY)).toMatchObject({ ok: false })
  })
})

describe('status: who holds a save', () => {
  it('the first issue keeps its place; a later open issue for the same save does not take it', () => {
    const s = sha('same')
    const map = holders(noIndex, noRemoved, [rec(s, 'checking', 9), rec(s, 'waiting', 2)])
    expect(map.get(s)).toMatchObject({ issue: 2, status: 'waiting' })
  })

  it('removed.json beats an accepted item, and an accepted item beats any open record', () => {
    const s = sha('r')
    const index = { items: [{ save: s, id: '0123456789abcdef', date: DAY }] }
    expect(holders(index, { removed: [{ save: s }] }, [rec(s, 'waiting', 1)]).get(s)?.status).toBe('removed')
    expect(holders(index, noRemoved, [rec(s, 'waiting', 1)]).get(s)).toMatchObject({ status: 'accepted', item: '0123456789abcdef' })
  })

  it('a denial that can be sent again is replaced by a later issue; a file denial is not', () => {
    const s = sha('d')
    const again = holders(noIndex, noRemoved, [rec(s, 'denied', 1, { reason: 'limit-total', resend: true }), rec(s, 'checking', 5)])
    expect(again.get(s)).toMatchObject({ issue: 5, status: 'checking' })
    const final = holders(noIndex, noRemoved, [rec(s, 'denied', 1, { reason: 'flagged', resend: false }), rec(s, 'checking', 5)])
    expect(final.get(s)).toMatchObject({ issue: 1, status: 'denied' })
  })

  it('admit: a second issue is held by the first; the same issue asking again keeps its own place; a resendable denial may queue', () => {
    const s = sha('a')
    const map = holders(noIndex, noRemoved, [rec(s, 'waiting', 1)])
    expect(admit(map, s, 2)).toMatchObject({ held: true, holder: { issue: 1 } })
    expect(admit(map, s, 1)).toEqual({ held: false })
    expect(admit(map, sha('other'), 2)).toEqual({ held: false })
    const denied = holders(noIndex, noRemoved, [rec(s, 'denied', 1, { reason: 'flagged', resend: false })])
    expect(admit(denied, s, 2)).toMatchObject({ held: true })
    const resend = holders(noIndex, noRemoved, [rec(s, 'denied', 1, { reason: 'consent', resend: true })])
    expect(admit(resend, s, 2)).toEqual({ held: false })
  })

  it('queue positions come from order: waiting and being checked, oldest issue first, from 1', () => {
    const a = sha('a')
    const b = sha('b')
    const c = sha('c')
    const map = holders(noIndex, noRemoved, [rec(c, 'waiting', 30), rec(a, 'waiting', 10), rec(b, 'needs-person', 20)])
    const pos = positions(map)
    expect(pos.get(a)).toBe(1)
    expect(pos.get(c)).toBe(2)
    expect(pos.has(b)).toBe(false)
  })
})

describe('status: the sentences', () => {
  it('uses the fixed sentences, with the queue number only', () => {
    const s = sha('s')
    expect(sentence(rec(s, 'waiting', 1), 4)).toBe('Somebody already sent this. It is number 4 in the queue.')
    expect(sentence(rec(s, 'checking', 1), 1)).toBe('This is being checked right now.')
    expect(sentence(rec(s, 'needs-person', 1), undefined)).toBe('The robot was not sure. A maintainer will look.')
    expect(sentence(rec(s, 'accepted', undefined, { item: '0123456789abcdef' }), undefined)).toBe(THANKS_TEXT)
    expect(sentence(rec(s, 'denied', 1, { reason: 'psp', resend: false }), undefined)).toBe(REASONS.psp)
    expect(sentence(rec(s, 'denied', 1, { reason: 'age', resend: true }), undefined)).toBe(REASONS.age + ' You can send this save again once that is put right.')
    expect(sentence(rec(s, 'removed', undefined, { reason: 'removed' }), undefined)).toBe(REASONS.removed)
  })
})

describe('status: what the file holds', () => {
  it('only public fields, in a fixed order, and no names or text', () => {
    const s = sha('p')
    const line = publicLine({ save: s, kind: 'save', status: 'waiting', issue: 7, day: DAY, reason: undefined, item: undefined })
    expect(Object.keys(line)).toEqual(['save', 'kind', 'status', 'issue', 'day'])
    const accepted = publicLine({ save: s, kind: 'save', status: 'accepted', issue: 7, day: DAY, item: '0123456789abcdef' })
    expect(Object.keys(accepted)).toEqual(['save', 'kind', 'status', 'day', 'item'])
  })

  it('a hundred thousand saves: how big the file is, and the split by first hex character', () => {
    const entries: Rec[] = []
    for (let i = 0; i < 100_000; i++) {
      const save = sha(String(i))
      entries.push(i % 10 === 0
        ? { save, kind: 'save', status: 'waiting', issue: i + 1, day: DAY }
        : { save, kind: 'save', status: 'accepted', day: DAY, item: save.slice(0, 16) })
    }
    const files = serializeStatus({ format: 1, entries: entries.sort((a, b) => (a.save < b.save ? -1 : 1)) })
    const top = files.get('status.json')!
    const bytes = [...files.values()].reduce((n, t) => n + Buffer.byteLength(t), 0)
    // Report the size for the pull request: one line per save, and whether the split was needed.
    console.log(`status at 100,000 saves: ${Buffer.byteLength(top)} bytes in status.json; ${files.size} files, ${bytes} bytes in all`)
    expect(files.size).toBe(17)
    expect(top).toContain('"split": "first-hex"')
    for (const [path, text] of files) if (path !== 'status.json') expect(Buffer.byteLength(text)).toBeLessThan(SPLIT_LIMIT_BYTES)
    const shardEntries = [...files].filter(([p]) => p.startsWith('status/')).reduce((n, [, t]) => n + (JSON.parse(t) as { entries: unknown[] }).entries.length, 0)
    expect(shardEntries).toBe(100_000)
  })

  it('a small library stays in one status.json file, with no split', () => {
    const files = serializeStatus(buildStatus(noIndex, noRemoved, [rec(sha('one'), 'checking', 1)]))
    expect([...files.keys()]).toEqual(['status.json'])
    expect(JSON.parse(files.get('status.json')!)).toEqual({ format: 1, entries: [expect.objectContaining({ status: 'checking', issue: 1 })] })
  })
})
