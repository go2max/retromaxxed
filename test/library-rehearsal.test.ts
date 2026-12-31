import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'

/* The rehearsal plays the whole library path with made-up files and fake answers. It must pass on every run. */
describe('library rehearsal (#341)', () => {
  it('plays every step as the rules say, and exits 0', () => {
    const script = fileURLToPath(new URL('../scripts/library-rehearsal.mjs', import.meta.url))
    const out = execFileSync(process.execPath, [script], { encoding: 'utf8', timeout: 120_000 })
    expect(out).toMatch(/(\d+) of \1 steps as the rules say/)
    expect(out).not.toMatch(/^FAIL/m)
  }, 130_000)
})
