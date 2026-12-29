import { describe, expect, it } from 'vitest'
import { onlyUsableCardId } from '../src/renderer/src/move/auto-pick'

const card = (id: string, ok: boolean | null, isOld = false, files: (number | null)[] = [0]) => ({
  id, isOld, verdict: ok === null ? null : { ok }, partitions: files.map((n) => ({ files: n }))
})

describe('choosing the new card for the person', () => {
  it('chooses the card when it is the only one that can take the image', () => {
    expect(onlyUsableCardId([card('a', true)])).toBe('a')
    expect(onlyUsableCardId([card('old', true, true), card('new', true)])).toBe('new')
  })
  it('chooses nothing when two cards can take the image', () => {
    expect(onlyUsableCardId([card('a', true), card('b', true)])).toBeNull()
  })
  it('chooses nothing when no card can take the image', () => {
    expect(onlyUsableCardId([])).toBeNull()
    expect(onlyUsableCardId([card('a', false), card('b', null)])).toBeNull()
  })
  it('never chooses the old card, even when it is the only card in the reader', () => {
    expect(onlyUsableCardId([card('old', true, true)])).toBeNull()
  })
  it('never chooses a card that holds files or can\'t be read: writing would erase it', () => {
    expect(onlyUsableCardId([card('photos', true, false, [3])])).toBeNull()
    expect(onlyUsableCardId([card('mixed', true, false, [0, 1])])).toBeNull()
    expect(onlyUsableCardId([card('unreadable', true, false, [null])])).toBeNull()
  })
  it('chooses a card without any partition', () => {
    expect(onlyUsableCardId([card('blank', true, false, [])])).toBe('blank')
  })
})
