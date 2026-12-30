import { describe, expect, it } from 'vitest'
import { consolesForExt, planImport, type IncomingFile } from '../src/core/game-import'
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

// Copy anyway (#362): one flagged file, chosen by the person, in one plan. Fake answers only.
const FLAGGED = { kind: 'warned' as const, warnings: 3, scanners: 70 }
const flagged = (name: string, kind: 'game' | 'program' | 'archive' = 'game'): IncomingFile => {
  const v = safetyFor(FLAGGED, kind)
  return { name, bytes: 1000, text: null, link: false, safety: { block: v.block, note: null, warned: { warnings: 3, scanners: 70 } } }
}
const planWith = (files: IncomingFile[], anyway: number[] = [], choices: Record<string, string> = {}) =>
  planImport({ ...base, choices: { ...base.choices, ...choices }, files, anyway: new Set(anyway) })

describe('copy anyway: one flagged file, chosen by the person', () => {
  it('default: a flagged game is still not copied, and the row offers the choice', () => {
    const plan = planWith([flagged('made-up-flagged.nes')])
    expect(plan.items[0]!.status).toBe('refused')
    expect(plan.items[0]!.reason).toBe("This file is flagged: 3 of 70 scanners warn: don't use it. It isn't copied.")
    expect(plan.items[0]!.copyAnyway).toBe(true)
  })

  it('a chosen flagged game is copied, and its line says it was copied although the scanners warned', () => {
    const plan = planWith([flagged('made-up-flagged.nes')], [0])
    expect(plan.items[0]!.status).toBe('ready')
    expect(plan.items[0]!.rel).toBe('nes/made-up-flagged.nes')
    expect(plan.items[0]!.warning).toBe('Copied although 3 of 70 scanners warned.')
    expect(plan.invalidAnyway).toEqual([])
  })

  it('a second press takes the choice back: without it the file is refused again', () => {
    expect(planWith([flagged('made-up-flagged.nes')], []).items[0]!.status).toBe('refused')
  })

  it('a program is never offered and stays blocked, even when the window asks', () => {
    const plan = planWith([flagged('made-up-tool.sh', 'program')], [0])
    expect(plan.items[0]!.copyAnyway).toBe(false)
    expect(plan.items[0]!.status).toBe('refused')
    expect(plan.invalidAnyway).toEqual([0])
  })

  it('an archive is offered only when its destination is a console folder; otherwise it stays blocked', () => {
    const zipConsoles = consolesForExt('.zip')
    expect(zipConsoles.length).toBeGreaterThan(1) // no single console: the destination can't be told apart
    expect(planWith([flagged('made-up-pack.zip', 'archive')]).items[0]!.copyAnyway).toBe(false)
    const folder = zipConsoles[0]!.folder
    const withChoice = planWith([flagged('made-up-pack.zip', 'archive')], [0], { '.zip': folder })
    expect(withChoice.items[0]!.copyAnyway).toBe(true)
    expect(withChoice.items[0]!.status).toBe('ready')
  })

  it('a game file that would go to the ports folder is never offered', () => {
    const consoles = [{ ...consolesForExt('.sh')[0]!, folder: 'ports', extensions: ['.pck'] }]
    const file = flagged('made-up-pack.pck')
    const plan = planImport({ files: [file], choices: { '.pck': 'ports' }, existing: new Set(), cardGames: [], freeBytes: 1e9, fat: false, anyway: new Set([0]), consoles })
    expect(plan.items[0]!.copyAnyway).toBe(false)
    expect(plan.items[0]!.status).toBe('refused')
  })

  it('an id the plan never offered the choice for is refused', () => {
    const plan = planWith([flagged('made-up-flagged.nes')], [0, 7])
    expect(plan.invalidAnyway).toEqual([7])
    expect(plan.items[0]!.status).toBe('ready')
  })

  it('other refusals cannot be overridden: a bad name stays refused', () => {
    const plan = planWith([flagged('made-up:bad.nes')], [0])
    expect(plan.items[0]!.status).toBe('refused')
    expect(plan.items[0]!.reason).not.toMatch(/flagged/)
  })

  it('a set: a flagged member keeps the whole set out until that member is chosen, then the set copies whole', () => {
    // A console that takes both the sheet and its track, so the set needs no other choice.
    const cueFolder = consolesForExt('.cue').map((c) => c.folder).find((f) => consolesForExt('.bin').some((b) => b.folder === f))!
    expect(cueFolder).toBeDefined()
    const cue = { name: 'made-up-disc.cue', bytes: 100, text: 'FILE "made-up-track.bin" BINARY\n', link: false }
    const track = { name: 'made-up-track.bin', bytes: 1000, text: null, link: false }
    const flaggedCue: IncomingFile = { ...cue, safety: { block: safetyFor(FLAGGED, 'game').block, note: null, warned: { warnings: 3, scanners: 70 } } }
    const withoutChoice = planWith([flaggedCue, track], [], { '.cue': cueFolder, '.bin': cueFolder })
    expect(withoutChoice.items.map((i) => i.status)).toEqual(['refused', 'refused'])
    expect(withoutChoice.items[1]!.reason).toMatch(/goes with made-up-disc\.cue/)
    const chosen = planWith([flaggedCue, track], [0], { '.cue': cueFolder, '.bin': cueFolder })
    expect(chosen.items.map((i) => i.status)).toEqual(['ready', 'ready'])
    expect(chosen.items[0]!.rel).toBe(`${cueFolder}/made-up-disc.cue`)
  })
})
