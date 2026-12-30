import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))

import type { Drive, Partition } from '../src/core/types'
import { sameCardAsConfirmed } from '../src/core/confirmed-card'
import { touchedFromHelper, touchedSentence } from '../src/core/touched'
import { cardMark } from '../src/core/card-mark'
import { initialState, nextState, type NewCardsContext } from '../src/core/new-cards'
import { mapJob } from '../src/main/new-cards'
import { checkFlash } from '../src/core/flash/check'
import { checkFormatTarget } from '../src/core/flash/format-check'
import { jobPartitions, validPartitions } from '../src/core/flash/job'

const GB = 1024 * 1024 * 1024

const part = (label: string, volumeId: string | null, size = 8 * GB): Partition => ({ label, filesystem: 'exfat', size, mountPath: null, volumeId })
const card = (id: string, partitions: Partition[], size = 16 * GB): Drive => ({ id, name: 'Card', size, bus: 'usb', removable: true, system: false, partitions })

describe('the ERASE is tied to the card it was typed for', () => {
  const first = card('/dev/sdb', [part('ROMS2', 'AAAA-1111')])

  it('the same slot, mark and "not seen gone" keep the confirmation', () => {
    const confirmed = { id: '/dev/sdb', mark: cardMark(first), goneSince: false }
    expect(sameCardAsConfirmed(confirmed, first)).toBe(true)
  })

  it('another card in the slot with the same sizes but another volume id does not', () => {
    const confirmed = { id: '/dev/sdb', mark: cardMark(first), goneSince: false }
    expect(sameCardAsConfirmed(confirmed, card('/dev/sdb', [part('ROMS2', 'BBBB-2222')]))).toBe(false)
  })

  it('once seen gone, the same card is not the confirmed one any more', () => {
    const confirmed = { id: '/dev/sdb', mark: cardMark(first), goneSince: true }
    expect(sameCardAsConfirmed(confirmed, first)).toBe(false)
  })

  it('no confirmation, no card, or another slot: never', () => {
    expect(sameCardAsConfirmed(null, first)).toBe(false)
    expect(sameCardAsConfirmed({ id: '/dev/sdb', mark: cardMark(first), goneSince: false }, null)).toBe(false)
    expect(sameCardAsConfirmed({ id: '/dev/sdc', mark: cardMark(first), goneSince: false }, first)).toBe(false)
  })
})

describe('the three ways a failed step can leave the card', () => {
  it('the sentence for each', () => {
    expect(touchedSentence('no')).toBe('Nothing was written to the card.')
    expect(touchedSentence('partly')).toBe('The card was partly written, so it must be prepared again before it is used.')
    expect(touchedSentence('unknown')).toBe("We can't tell whether something was written. Treat the card as empty and start this step again.")
  })

  it('a helper answer maps to one of them, and no answer is "can\'t tell"', () => {
    expect(touchedFromHelper(false)).toBe('no')
    expect(touchedFromHelper(true)).toBe('partly')
    expect(touchedFromHelper(undefined)).toBe('unknown')
    expect(touchedFromHelper(null)).toBe('unknown')
  })

  const ctx: NewCardsContext = { minSystemBytes: 4 * GB, minGamesBytes: 4 * GB }
  const working = { ...initialState(), step: 'system-card' as const, phase: 'working' as const }

  it('a failed write page says which one, for each', () => {
    for (const [touched, sentence] of [
      ['no', 'Nothing was written to the card.'],
      ['partly', 'The card was partly written, so it must be prepared again before it is used.'],
      ['unknown', "We can't tell whether something was written. Treat the card as empty and start this step again."]
    ] as const) {
      const failed = nextState(working, { type: 'failed', reason: 'write-error', touched }, ctx)
      expect(failed.phase).toBe('failed')
      expect(failed.reason.endsWith(sentence), touched).toBe(true)
    }
  })

  it('a stop says which one too', () => {
    expect(nextState(working, { type: 'stop', touched: 'no' }, ctx).reason).toBe('Stopped. Nothing was written to the card.')
    expect(nextState(working, { type: 'stop', touched: 'partly' }, ctx).reason).toMatch(/partly written/)
  })

  it('a card taken out while working says which one, first second or at the end', () => {
    const firstSecond = nextState(working, { type: 'card-removed', touched: 'no' }, ctx)
    expect(firstSecond.phase).toBe('pulled')
    expect(firstSecond.reason).toMatch(/Nothing was written to the card\./)
    const atTheEnd = nextState(working, { type: 'card-removed', touched: 'partly' }, ctx)
    expect(atTheEnd.reason).toMatch(/partly written/)
  })

  it('a helper that died without an answer is "can\'t tell", never "nothing written"', () => {
    const out = mapJob({ kind: 'no-result' })
    expect(out).toEqual({ status: 'failed', reason: 'other', touched: 'unknown' })
  })

  it('the helper outcomes keep how far the card went', () => {
    const helper = (outcome: Record<string, unknown>) => mapJob({ kind: 'result', result: { token: 't', status: 'failed', outcome } as never })
    expect(helper({ status: 'failed', reason: 'other', cardTouched: false })).toMatchObject({ touched: 'no' })
    expect(helper({ status: 'failed', reason: 'other', cardTouched: true })).toMatchObject({ touched: 'partly' })
    expect(helper({ status: 'failed', reason: 'card-removed', cardTouched: true })).toMatchObject({ status: 'pulled', touched: 'partly' })
    expect(helper({ status: 'failed', reason: 'card-removed', cardTouched: false })).toMatchObject({ status: 'pulled', touched: 'no' })
    expect(helper({ status: 'failed', reason: 'cancelled', cardTouched: true })).toMatchObject({ status: 'stopped', touched: 'partly' })
    expect(helper({ status: 'failed', reason: 'did-not-match', cardTouched: true })).toMatchObject({ status: 'failed', reason: 'check-mismatch', touched: 'partly' })
    expect(helper({ status: 'failed', reason: 'not-permitted', cardTouched: false })).toMatchObject({ reason: 'not-permitted', touched: 'no' })
  })
})

describe('the write checks see the volume id too (Linux gives one per partition)', () => {
  const image = { ok: true as const, path: '/tmp/x.img', size: 1 * GB, sha256: '', sha1: '', partitions: [] }
  const opts = { platform: 'linux' as const, minCardBytes: 1 * GB, protectedPaths: [] }
  const seen = card('/dev/sdb', [part('ROMS2', 'AAAA-1111')])

  it('flash: the same sizes and labels but another volume id is a changed card', () => {
    const target = { id: '/dev/sdb', name: 'Card', size: 16 * GB, partitions: seen.partitions }
    expect(checkFlash(target, [seen], image, null, opts)).toEqual({ ok: true })
    expect(checkFlash(target, [card('/dev/sdb', [part('ROMS2', 'BBBB-2222')])], image, null, opts)).toEqual({ ok: false, reason: 'changed' })
  })

  it('format: the same check, so the same refusal', () => {
    const target = { id: '/dev/sdb', name: 'Card', size: 16 * GB, partitions: seen.partitions }
    expect(checkFormatTarget(target, [seen], [], 'linux', []).ok).toBe(true)
    const swapped = checkFormatTarget(target, [card('/dev/sdb', [part('ROMS2', 'BBBB-2222')])], [], 'linux', [])
    expect(swapped).toMatchObject({ ok: false, reason: 'changed' })
  })

  it('the volume id reaches the helper: the job keeps it, so the helper can check it too', () => {
    const kept = jobPartitions(seen.partitions)
    expect(kept[0]!.volumeId).toBe('AAAA-1111')
    expect(validPartitions(kept)).toBe(true)
  })
})
