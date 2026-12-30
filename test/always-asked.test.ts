import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Erase, delete, replace, adding our software, sending and passwords are never answered in advance, in either way.
const ROOT = fileURLToPath(new URL('../', import.meta.url))
const DOC = `${ROOT}docs/maintainers/filling-in.md`
const DOC_MARK = '**Always asked**'
const ALWAYS_ASKED_KINDS = ['erase', 'delete', 'replace', 'add-software', 'send', 'password'] as const

/** The pages (under src/renderer/src) where those actions are asked, and the kind each one is for. */
const PAGES: Record<string, string> = {
  'format/FormatCardScreen.tsx': 'erase',
  'new-cards/NewCardsPage.tsx': 'erase',
  'new-cards/PairPage.tsx': 'erase',
  'safe-files/SafeFilesSettings.tsx': 'password',
  'tools/wifi-file/tool.tsx': 'password',
  'tools/retroachievements/tool.tsx': 'password',
  'move/StepWrite.tsx': 'replace',
  'tools/unused-media/tool.tsx': 'delete',
  'SaveShare.tsx': 'send',
  'Saves.tsx': 'replace',
  'tools/portmaster-install/tool.tsx': 'add-software'
}

function docRows(): { file: string; text: string }[] {
  return readFileSync(DOC, 'utf8')
    .split('\n')
    .flatMap((line) => {
      const m = /^\| `([^`]+\.tsx)` \|(.*)\|$/.exec(line)
      return m ? [{ file: m[1] ?? '', text: m[2] ?? '' }] : []
    })
}

// No fill function is given these actions: none has a suggestion. The handheld side is in handheld-always-asked.test.ts.
describe('always asked: pages and the field list', () => {
  const rows = docRows()

  it('every page where these actions are asked has a row marked "Always asked" with its kind', () => {
    for (const [file, kind] of Object.entries(PAGES)) {
      const row = rows.find((r) => r.file === file)
      expect(row, `no row for ${file}`).toBeDefined()
      expect(row?.text, `${file} is not marked`).toContain(DOC_MARK)
      expect(row?.text, `${file} has no "${kind}" mark`).toContain(`(${kind})`)
    }
  })

  it('every marked row is one of these pages (no silent extra)', () => {
    const marked = rows.filter((r) => r.text.includes(DOC_MARK)).map((r) => r.file)
    expect(marked.filter((file) => !(file in PAGES))).toEqual([])
  })

  it('every kind in the code is used by at least one page', () => {
    const used = new Set(Object.values(PAGES))
    for (const kind of ALWAYS_ASKED_KINDS) expect(used.has(kind), `kind ${kind} has no page`).toBe(true)
  })
})
