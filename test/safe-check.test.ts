import { describe, expect, it } from 'vitest'
import { itemWords, kindOf, nextToAsk, orderItems, readRun, tally, type CheckItem, type CheckRun } from '../src/core/safe-check'

const sha = (c: string) => c.repeat(64)
const card = 'drv-1|fp-A'

function raw(rel: string, kind: 'program' | 'archive' | 'game', extra: Partial<Omit<CheckItem, 'index'>> = {}): Omit<CheckItem, 'index'> {
  return { kind, name: rel.slice(rel.lastIndexOf('/') + 1), consoleName: '', rel, sha: sha('a'), unreadable: false, verdict: null, checkedAt: null, ...extra }
}

describe('order of the list', () => {
  it('puts programs first, then archives, then games, each by path', () => {
    const items = orderItems([raw('snes/b.sfc', 'game'), raw('zz.zip', 'archive'), raw('ports/tool.sh', 'program'), raw('gba/a.gba', 'game'), raw('ports/a.sh', 'program')])
    expect(items.map((i) => i.rel)).toEqual(['ports/a.sh', 'ports/tool.sh', 'zz.zip', 'gba/a.gba', 'snes/b.sfc'])
    expect(items.map((i) => i.index)).toEqual([0, 1, 2, 3, 4])
  })

  it('treats anything in the ports folder as a program and zip, 7z and rar as archives', () => {
    expect(kindOf('ports', 'game.sh')).toBe('program')
    expect(kindOf('PORTS', 'x.elf')).toBe('program')
    expect(kindOf('gba', 'pack.7Z')).toBe('archive')
    expect(kindOf('gba', 'pack.rar')).toBe('archive')
    expect(kindOf('gba', 'Zelda.gba')).toBe('game')
  })
})

describe('words for each file', () => {
  it('a file that could not be read is never shown as fine, missing or empty', () => {
    const item = orderItems([raw('gba/a.gba', 'game', { sha: null, unreadable: true })])[0]!
    expect(itemWords(item)).toBe("Couldn't read this file")
  })

  it('a file not asked about yet says so', () => {
    const item = orderItems([raw('gba/a.gba', 'game')])[0]!
    expect(itemWords(item)).toBe('Not checked yet')
  })

  it('a checked file uses the words of safe-files.ts', () => {
    const item = orderItems([raw('gba/a.gba', 'game', { verdict: { kind: 'warned', warnings: 3, scanners: 70 } })])[0]!
    expect(itemWords(item)).toBe("3 of 70 scanners warn: don't use it")
  })
})

describe('the counts and the next file', () => {
  const run = (items: Omit<CheckItem, 'index'>[]): CheckRun => ({ version: 1, card, startedAt: '2026-06-10T12:00:00Z', items: orderItems(items) })

  it('counts checked, warned, unreadable and what is left, from the saved items', () => {
    const r = run([
      raw('ports/a.sh', 'program', { verdict: { kind: 'no-report' } }),
      raw('gba/b.gba', 'game', { verdict: { kind: 'warned', warnings: 1, scanners: 70 } }),
      raw('gba/c.gba', 'game', { sha: null, unreadable: true }),
      raw('gba/d.gba', 'game', { verdict: { kind: 'couldnt-ask', reason: 'limit' } }),
      raw('gba/e.gba', 'game'),
    ])
    expect(tally(r)).toEqual({ total: 5, checked: 2, warned: 1, unreadable: 1, left: 2 })
  })

  it('asks the first file in list order that is still unanswered', () => {
    const r = run([
      raw('ports/a.sh', 'program', { verdict: { kind: 'no-report' } }),
      raw('gba/b.gba', 'game', { verdict: { kind: 'couldnt-ask', reason: 'limit' } }),
      raw('gba/c.gba', 'game'),
    ])
    expect(nextToAsk(r)?.rel).toBe('gba/b.gba')
  })

  it('a kind left out is not asked about, and the others still are', () => {
    const r = run([raw('ports/a.sh', 'program'), raw('gba/b.gba', 'game'), raw('zz.zip', 'archive')])
    expect(nextToAsk(r, ['game'])?.rel).toBe('gba/b.gba')
    expect(nextToAsk(r, ['archive', 'program'])?.rel).toBe('ports/a.sh')
    expect(nextToAsk(r, [])).toBeNull()
  })

  it('never asks about an unreadable file', () => {
    const r = run([raw('gba/c.gba', 'game', { sha: null, unreadable: true })])
    expect(nextToAsk(r)).toBeNull()
  })
})

describe('reading a saved run back', () => {
  const good = JSON.stringify({
    version: 1,
    card,
    startedAt: '2026-06-10T12:00:00Z',
    items: [
      { kind: 'program', name: 'a.sh', consoleName: 'Ports', rel: 'ports/a.sh', sha: sha('a'), unreadable: false, verdict: { kind: 'no-report' }, checkedAt: null },
      { kind: 'game', name: 'b.gba', consoleName: 'gba', rel: 'gba/b.gba', sha: 'not-a-checksum', unreadable: false, verdict: null, checkedAt: null },
    ],
  })

  it('keeps the items and turns a bad checksum into an unreadable file', () => {
    const r = readRun(good, card)!
    expect(r.items).toHaveLength(2)
    expect(r.items[1]!.unreadable).toBe(true)
    expect(itemWords(r.items[1]!)).toBe("Couldn't read this file")
  })

  it('does not reuse a run made for another card', () => {
    expect(readRun(good, 'drv-2|fp-B')).toBeNull()
  })

  it('a damaged or missing file starts again rather than showing old answers', () => {
    expect(readRun('{not json', card)).toBeNull()
    expect(readRun(null, card)).toBeNull()
  })

  it('drops an item with a damaged kind or verdict, and keeps the rest', () => {
    const text = JSON.stringify({
      version: 1,
      card,
      startedAt: '',
      items: [
        { kind: 'weird', name: 'x', rel: 'x', sha: sha('a') },
        { kind: 'game', name: 'y', rel: 'y', sha: sha('b'), verdict: { kind: 'fine-trust-me' } },
      ],
    })
    const r = readRun(text, card)!
    expect(r.items).toHaveLength(1)
    expect(r.items[0]!.verdict).toBeNull()
  })
})
