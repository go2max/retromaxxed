import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NOT_THIS_CARD } from '../src/core/card-messages'

/** Every window file that maps a "couldn't apply" reason to words must also map "other-card" to the shared sentence. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return filesUnder(path)
    return /\.tsx?$/.test(name) ? [path] : []
  })
}

describe('the other-card reason', () => {
  it('is the one sentence the app shows', () => {
    expect(NOT_THIS_CARD).toBe('This is not the card you looked at. Nothing was changed.')
  })

  it('is known by every window message map that knows changed-since-preview', () => {
    const maps = filesUnder(join(__dirname, '..', 'src', 'renderer')).filter((f) => readFileSync(f, 'utf8').includes("'changed-since-preview': '"))
    expect(maps.length).toBeGreaterThan(0)
    for (const file of maps) {
      expect(readFileSync(file, 'utf8'), file).toContain("'other-card': NOT_THIS_CARD")
    }
  })
})
