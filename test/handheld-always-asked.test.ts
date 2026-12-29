import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// On the handheld, the always-asked questions (adding our software, replacing a save, removing, clearing) are asked
// with No marked first in both ways. A Yes is never marked first for them (docs/maintainers/filling-in.md, "Always asked").
const ROOT = fileURLToPath(new URL('../', import.meta.url))
const FILES = ['handheld/app.sh', 'handheld/screens/45-save-copies.sh', 'handheld/screens/40-clean-up.sh']

/** The question text of every ui_yesno call that asks one of the always-asked actions. */
const ALWAYS = [/Install\?/, /Install RK3326 Studio now\?/, /Remove RK3326 Studio\?/, /Bring back this copy of/, /Remove it now\?/]

describe('handheld: always-asked questions default to No', () => {
  const calls: { file: string; line: string }[] = []
  for (const file of FILES) {
    for (const line of readFileSync(`${ROOT}${file}`, 'utf8').split('\n')) {
      if (line.includes('ui_yesno')) calls.push({ file, line })
    }
  }

  it('each always-asked question is asked with No marked first', () => {
    for (const rx of ALWAYS) {
      const hits = calls.filter((c) => rx.test(c.line))
      expect(hits.length, `no question matches ${rx}`).toBeGreaterThan(0)
      for (const hit of hits) expect(hit.line, hit.file).toMatch(/ui_yesno .*\bno\b/)
    }
  })
})
