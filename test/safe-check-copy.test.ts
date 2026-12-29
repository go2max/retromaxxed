import { describe, expect, it } from 'vitest'
import { planImport, type IncomingFile } from '../src/core/game-import'
import { kindOfName, safetyFor } from '../src/core/safe-check'

// Made-up names, sizes and checksums only. Nothing here reaches a network.
const base = { choices: { '.nes': 'nes', '.gba': 'gba' }, existing: new Set<string>(), freeBytes: 10 ** 12, fat: false }
function file(name: string, safety: IncomingFile['safety']): IncomingFile {
  return { name, bytes: 1000, text: null, link: false, safety }
}

describe('what a check means for copying', () => {
  it('a warned file is never copied, and says why', () => {
    const s = safetyFor({ kind: 'warned', warnings: 3, scanners: 70 }, 'game')
    expect(s.block).toBe("This file is flagged: 3 of 70 scanners warn: don't use it. It isn't copied.")
    expect(safetyFor({ kind: 'warned', warnings: 1, scanners: 70 }, 'program').block).not.toBeNull()
  })

  it('no key, no yes and no internet block nothing, and say "Not checked"', () => {
    for (const v of [{ kind: 'not-checked' as const }, { kind: 'couldnt-ask' as const, reason: 'no-internet' as const }]) {
      for (const kind of ['program', 'game', 'archive'] as const) {
        const s = safetyFor(v, kind)
        expect(s.block).toBeNull()
        expect(s.note).toMatch(/^Not checked/)
      }
    }
  })

  it('a program whose answer is still due waits; a game goes on and is marked later', () => {
    const waiting = safetyFor({ kind: 'couldnt-ask', reason: 'limit' }, 'program')
    expect(waiting.block).toMatch(/isn't copied yet/)
    const later = safetyFor({ kind: 'couldnt-ask', reason: 'limit' }, 'game')
    expect(later.block).toBeNull()
    expect(later.note).toMatch(/marked when the answer comes/)
  })

  it('a file not known there is only "not known", never "safe"', () => {
    const s = safetyFor({ kind: 'not-known' }, 'game')
    expect(s.note).toBe('Not known there. That is not the same as safe.')
    expect(s.note).not.toMatch(/^Safe|is safe|clean/i)
  })

  it('classifies by name: programs, archives, games', () => {
    expect(kindOfName('made-up-tool.sh')).toBe('program')
    expect(kindOfName('made-up-pack.7z')).toBe('archive')
    expect(kindOfName('made-up-game.gba')).toBe('game')
  })
})

describe('the importer and Safe Files', () => {
  it('a blocked file is refused with its reason and is not ready to copy', () => {
    const blocked = safetyFor({ kind: 'warned', warnings: 2, scanners: 70 }, 'game')
    const plan = planImport({ ...base, files: [file('made-up-bad.nes', { block: blocked.block, note: null })] })
    expect(plan.items[0]!.status).toBe('refused')
    expect(plan.items[0]!.reason).toBe("This file is flagged: 2 of 70 scanners warn: don't use it. It isn't copied.")
  })

  it('a file with no answer is ready and carries its "Not checked" line', () => {
    const note = safetyFor({ kind: 'not-checked' }, 'game')
    const plan = planImport({ ...base, files: [file('made-up-plain.nes', { block: note.block, note: note.note })] })
    expect(plan.items[0]!.status).toBe('ready')
    expect(plan.items[0]!.warning).toBe('Not checked. Nothing was asked, so nothing was blocked.')
  })

  it('a file with a block and a file with none are decided separately', () => {
    const plan = planImport({
      ...base,
      files: [
        file('made-up-a.nes', { block: 'This file is flagged: 1 of 70 scanners warn: don\'t use it. It isn\'t copied.', note: null }),
        file('made-up-b.gba', { block: null, note: 'Nobody reported a problem' }),
      ],
    })
    expect(plan.items.map((i) => i.status)).toEqual(['refused', 'ready'])
  })
})
