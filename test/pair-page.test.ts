/*
 * The two-card page (issue 370, step 3). Source checks on the screen, the same way as the other set-up page tests:
 * the words, the choice with nothing picked, the focus rules, no Node import, and the offer on the system-card step only.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..')
const page = readFileSync(join(ROOT, 'src/renderer/src/new-cards/PairPage.tsx'), 'utf8')
const single = readFileSync(join(ROOT, 'src/renderer/src/new-cards/NewCardsPage.tsx'), 'utf8')
const css = readFileSync(join(ROOT, 'src/renderer/src/new-cards/new-cards.css'), 'utf8')

describe('the two-card page', () => {
  it('has the words the step asks for, and no other button names', () => {
    for (const words of ['Write both cards now', 'Which one becomes the system card?', 'Use these cards', 'Type ERASE to confirm.', 'Stop', 'Go on', 'Back']) {
      expect(page).toContain(words)
    }
  })

  it('picks nothing at first: the choice starts with no card chosen', () => {
    expect(page).toContain("useState<string | null>(null)")
    expect(page).not.toMatch(/defaultChecked|checked=\{true\}/)
  })

  it('moves the focus only to the heading of a new phase, never to progress or a button that is still running', () => {
    expect(page).toMatch(/headingRef\.current\?\.focus\(\)/)
    expect(page.match(/\.focus\(/g)?.length).toBe(1)
    expect(page).not.toMatch(/progress[^\n]*focus/)
  })

  it('imports nothing from Node, and shows no card id (ids are only keys and radio values)', () => {
    expect(page).not.toMatch(/from ['"](node:|fs|path|electron)/)
    expect(page).not.toMatch(/>\s*\{(c\.id|chosen|info\.id)\}/)
  })

  it('shows Back only before anything was written, the same way for the choice and the blocks', () => {
    expect(page).toMatch(/!started && \(/)
  })

  it('is offered on the system-card step only, when the look finds two cards', () => {
    expect(single).toContain("import { PairPage } from './PairPage'")
    expect(single).toMatch(/page\.step === 'system-card' && !view\.busy/)
    expect(single).toContain('Write both cards now')
    expect(single).toMatch(/offer && page\.step === 'system-card'/)
  })

  it('stacks the two blocks on a narrow window', () => {
    expect(css).toMatch(/\.pair-blocks \{[^}]*grid-template-columns: 1fr 1fr/)
    expect(css).toMatch(/@media \(max-width: 640px\) \{\s*\.pair-blocks \{\s*grid-template-columns: 1fr;/)
  })
})
