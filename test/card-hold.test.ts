import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { anyCardHeld, holdCard, isCardHeld } from '../src/renderer/src/tools/card-hold'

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

  it('the app poll does not close a held card, and does not open a new card over a tool', () => {
    const app = read('App.tsx')
    expect(app).toMatch(/!isCardHeld\(current\.driveId\)/)
    expect(app).toMatch(/!anyCardHeld\(\)\) void open\(\(\) => window\.studio\.scanCardQuick/)
  })

  it('the tools tab holds its card while a tool is open', () => {
    const tabs = read('tools/index.tsx')
    expect(tabs).toMatch(/useEffect\(\(\) => \(openId === null \? undefined : holdCard\(driveId\)\), \[openId, driveId\]\)/)
  })
})
