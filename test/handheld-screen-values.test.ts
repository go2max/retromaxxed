import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Every value the handheld shows in a dialog (menu entries, questions, messages, text box titles) is on the list in
// docs/maintainers/filling-in.md ("Screen values"). A value with a variable part is listed with the variable as "…".
const ROOT = fileURLToPath(new URL('../', import.meta.url))
const DOC = `${ROOT}docs/maintainers/filling-in.md`
const CALL = /\bui_(menu|yesno|msg|textbox|input)\b/
const QUOTED = /"((?:[^"\\]|\\.)*)"/g

/** The shell files that show dialogs: app.sh and every screen. */
function handheldFiles(): string[] {
  const dir = `${ROOT}handheld/screens/`
  const screens = readdirSync(dir)
    .filter((f) => f.endsWith('.sh'))
    .sort()
    .map((f) => `${dir}${f}`)
  return [`${ROOT}handheld/app.sh`, ...screens]
}

/** A value as it is listed: a variable part (like $count or ${x}) becomes "…". */
export function normaliseValue(text: string): string {
  return text.replace(/\$\{[^}]*\}|\$\([^)]*\)|\$[A-Za-z_][A-Za-z0-9_]*/g, '…').replace(/\s+/g, ' ').trim()
}

/** Every quoted value on a dialog call, continued over lines that end in a backslash. */
export function valuesIn(file: string): string[] {
  const lines = readFileSync(file, 'utf8').split('\n')
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    if (!CALL.test(lines[i] ?? '')) continue
    let text = lines[i] ?? ''
    let j = i
    while ((lines[j] ?? '').endsWith('\\') && j + 1 < lines.length) text += ' ' + (lines[++j] ?? '')
    for (const m of text.matchAll(QUOTED)) {
      const value = normaliseValue(m[1] ?? '')
      if (value !== '' && /[A-Za-z]/.test(value)) out.push(value)
    }
  }
  return out
}

describe('handheld: every dialog value is on the list', () => {
  const doc = readFileSync(DOC, 'utf8')
  const all = handheldFiles().flatMap((file) => valuesIn(file).map((value) => ({ file, value })))

  it('finds the dialog values (guards against an empty scan)', () => {
    expect(all.length).toBeGreaterThan(80)
  })

  it('every value shown in a dialog is on the list in docs/maintainers/filling-in.md', () => {
    const missing = all.filter((v) => !doc.includes(v.value)).map((v) => `${v.file}: ${v.value}`)
    expect(missing).toEqual([])
  })
})
