import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Drive, Partition } from '../src/core/types'
import { afterPoll, anyCardHeld, holdCard, isCardHeld } from '../src/renderer/src/tools/card-hold'

const root = join(__dirname, '..', 'src', 'renderer', 'src')
const read = (file: string) => readFileSync(join(root, file), 'utf8')

describe('card hold (a tool open on a card keeps its page)', () => {
  it('holds a card until the hold is released', () => {
    const release = holdCard('card-a')
    expect(isCardHeld('card-a')).toBe(true)
    expect(anyCardHeld()).toBe(true)
    release()
    expect(isCardHeld('card-a')).toBe(false)
    expect(anyCardHeld()).toBe(false)
  })

  it('counts two holds on one card: it is free only after both are released', () => {
    const first = holdCard('card-b')
    const second = holdCard('card-b')
    first()
    expect(isCardHeld('card-b')).toBe(true)
    second()
    expect(isCardHeld('card-b')).toBe(false)
  })

  it('a second release of the same hold does not release another hold', () => {
    const first = holdCard('card-c')
    const second = holdCard('card-c')
    first()
    first()
    expect(isCardHeld('card-c')).toBe(true)
    second()
    expect(isCardHeld('card-c')).toBe(false)
  })

  const part = (size: number): Partition => ({ label: 'ROMS', filesystem: 'exfat', size, mountPath: '/media/ROMS' })
  const card = (id: string, size: number, parts = [size - 1000]): Drive => ({ id, name: 'Reader', size, bus: 'usb', removable: true, system: false, partitions: parts.map(part) })
  const poll = (found: Drive[], over: Partial<Parameters<typeof afterPoll>[0]> = {}) =>
    afterPoll({ openId: 'a', found, lastSeen: new Map([['a', card('a', 64_000)]]), newId: null, mayOpen: true, ...over })

  it('a card that drops out of one poll closes its page, but not while a tool is open on it', () => {
    expect(poll([])).toBe('close')
    const release = holdCard('a')
    expect(poll([])).toBe('keep')
    // It comes back: the same card, so nothing opens over the tool's result.
    expect(poll([card('a', 64_000)], { newId: 'a' })).toBe('keep')
    release()
    expect(poll([card('a', 64_000)], { newId: 'a' })).toEqual({ open: 'a' })
  })
  it('another card in the same reader closes the old page, also while a tool holds it', () => {
    const release = holdCard('a')
    expect(poll([card('a', 128_000)], { newId: 'a' })).toEqual({ open: 'a' })
    expect(poll([card('a', 64_000, [20_000, 43_000])])).toEqual({ open: 'a' })
    expect(poll([card('a', 128_000)], { mayOpen: false })).toBe('close')
    release()
  })
  it('a second card does not open over a tool', () => {
    const both = [card('a', 64_000), card('b', 32_000)]
    const release = holdCard('a')
    expect(poll(both, { newId: 'b' })).toBe('keep')
    release()
    expect(poll(both, { newId: 'b' })).toEqual({ open: 'b' })
  })
  it('a card put in for a guided step does not open over the steps', () => {
    expect(poll([card('b', 32_000)], { openId: null, newId: 'b', mayOpen: false })).toBe('keep')
    const app = read('App.tsx')
    expect(read('setup/SetUp.tsx')).toMatch(/return \(\) => onFocus\?\.\(false\)/)
    expect(app).toMatch(/guidedRef\.current = guidedOpen/)
    expect(app).toMatch(/mayOpen: answered\.current && !movingRef\.current && !guidedRef\.current/)
  })
  it('the app asks this rule after each poll, and remembers each card as listed', () => {
    const app = read('App.tsx')
    expect(app).toMatch(/const choice = afterPoll\(\{/)
    expect(app).toMatch(/lastSeen\.current\.set\(card\.id, card\)/)
  })

  it('the tools tab holds its card while a tool is open', () => {
    const tabs = read('tools/index.tsx')
    expect(tabs).toMatch(/useEffect\(\(\) => \(openId === null \? undefined : holdCard\(driveId\)\), \[openId, driveId\]\)/)
  })
})
