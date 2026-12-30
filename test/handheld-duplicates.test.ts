import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterAll, describe, expect, it } from 'vitest'
import { findDuplicates } from '../src/core/duplicates'
import { consoleInfo } from '../src/core/consoles'
import { duplicateGroupsAwk, duplicateTablesAwk } from '../src/core/handheld-duplicates'
import type { Game } from '../src/core/types'

// The handheld's duplicate rules, checked against the desktop's on one shared table (test/duplicate-table.tsv). The
// awk runs in mawk on Linux, like the other handheld tests; the desktop part runs everywhere.
const linux = process.platform === 'linux'
const CONSOLE_NAMES: Record<string, string> = { snes: 'Super Nintendo', gba: 'Game Boy Advance', nes: 'Nintendo (NES)', psx: 'PlayStation', mame: 'MAME', ports: 'Ports' }

interface Row { group: string; console: string; file: string; save: boolean; keep: boolean; bytes: number }

/** The shared table. Blank and "#" lines are skipped; the header line is skipped. */
function table(): Row[] {
  const text = readFileSync(join(__dirname, 'duplicate-table.tsv'), 'utf8').replace(/\r\n/g, '\n')
  const rows: Row[] = []
  for (const line of text.split('\n')) {
    if (line === '' || line.startsWith('#') || line.startsWith('group\t')) continue
    const [group, console, file, save, keep, bytes] = line.split('\t')
    if (group === undefined || console === undefined || file === undefined || save === undefined || keep === undefined) {
      throw new Error(`The table line has the wrong number of columns: ${line}`)
    }
    rows.push({ group, console, file, save: save === '1', keep: keep === '1', bytes: bytes === undefined ? 100 : Number(bytes) })
  }
  return rows
}

/** The groups the table expects: members (sorted) and the one copy to keep ('' for a tie, which is asked), by name. */
function expectedGroups(rows: Row[]): { members: string[]; keep: string; name: string }[] {
  const byName = new Map<string, Row[]>()
  for (const row of rows) {
    if (row.group === '-') continue
    byName.set(row.group, [...(byName.get(row.group) ?? []), row])
  }
  return [...byName.entries()].map(([name, members]) => {
    const keeps = members.filter((m) => m.keep)
    if (keeps.length > 1 || (keeps.length === 0 && !name.startsWith('tie'))) throw new Error(`Group ${name} has ${keeps.length} copies to keep`)
    return { name, members: members.map((m) => `${m.console}/${m.file}`).sort(), keep: keeps[0] ? `${keeps[0].console}/${keeps[0].file}` : '' }
  })
}

/** The desktop's answer for the table: the groups as "console/file" lists, the first one kept. Only files with a game
 *  extension of their console are games (the listing does this before findDuplicates sees them). */
function desktopGroups(rows: Row[], preferred?: string, language?: string): { members: string[]; keep: string }[] {
  const games: Game[] = rows.filter((r) => isGameFile(r)).map((r) => ({
    id: `${r.console}/${r.file}`,
    consoleFolder: r.console,
    consoleName: CONSOLE_NAMES[r.console] ?? r.console,
    fileName: r.file,
    title: r.file,
    bytes: r.bytes,
    hasSave: r.save
  }))
  return findDuplicates(games, preferred, undefined, language).map((g) => ({
    members: g.copies.map((c) => c.game.id).sort(),
    keep: g.copies.find((c) => c.suggestedKeep)?.game.id ?? ''
  }))
}

/** A file the listing would count as a game: its console's extension, and not a save. */
function isGameFile(r: Row): boolean {
  const info = consoleInfo(r.console)
  return info !== undefined && info.extensions.some((ext) => r.file.toLowerCase().endsWith(ext))
}

let workDir: string | null = null

/** The same rows as the index's "G" lines, run through the handheld's awk. Returns the same shape as desktopGroups. */
function handheldGroups(rows: Row[], preferred = '', language = ''): { members: string[]; keep: string }[] {
  if (!workDir) workDir = mkdtempSync(join(tmpdir(), 'rk3326-dup-'))
  const index = join(workDir, `index-${rows.length}-${preferred || 'none'}-${language || 'none'}.tsv`)
  // The index lists every plain file; the awk applies the game-extension rule itself.
  writeFileSync(index, rows.map((r) => ['G', 'home', r.console, r.file, r.file, String(r.bytes), r.save ? '1' : '0'].join('\t')).join('\n') + '\n')
  const program = `${duplicateTablesAwk()}\n${duplicateGroupsAwk()}`
  const run = spawnSync('awk', ['-F\t', '-v', `PREF=${preferred}`, '-v', `LPREF=${language}`, program, index], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } })
  if (run.status !== 0) throw new Error(`awk failed: ${run.stderr}`)
  // D: group, folder, title, copies. M: group, root, file, region, bytes, save, keep. The folder comes from D.
  const groups: { members: string[]; keep: string; folder: string }[] = []
  for (const line of run.stdout.split('\n')) {
    const f = line.split('\t')
    if (f[0] === 'D') groups[Number(f[1]) - 1] = { members: [], keep: '', folder: f[2]! }
    if (f[0] === 'M') {
      const g = groups[Number(f[1]) - 1]!
      const id = `${g.folder}/${f[3]}`
      g.members.push(id)
      if (f[7] === '1') g.keep = id
    }
  }
  return groups.map((g) => ({ members: g.members.sort(), keep: g.keep }))
}

/** The awk's raw output for the rows, as lines (the "one per game" list reads its X lines from this). */
function handheldRaw(rows: Row[], preferred = '', language = ''): string[] {
  if (!workDir) workDir = mkdtempSync(join(tmpdir(), 'rk3326-dup-'))
  const index = join(workDir, `raw-${rows.length}-${preferred || 'none'}-${language || 'none'}.tsv`)
  writeFileSync(index, rows.map((r) => ['G', 'home', r.console, r.file, r.file, String(r.bytes), r.save ? '1' : '0'].join('\t')).join('\n') + '\n')
  const program = `${duplicateTablesAwk()}\n${duplicateGroupsAwk()}`
  const run = spawnSync('awk', ['-F\t', '-v', `PREF=${preferred}`, '-v', `LPREF=${language}`, program, index], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } })
  if (run.status !== 0) throw new Error(`awk failed: ${run.stderr}`)
  return run.stdout.split('\n').filter((l) => l !== '')
}

/** Each group as "members|keep", sorted, so two answers compare whatever order they came in. */
function canon(groups: { members: string[]; keep: string }[]): string[] {
  return groups.map((g) => `${g.members.join(',')}|${g.keep}`).sort()
}

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true })
})

describe('the shared duplicate table', () => {
  const rows = table()
  const expected = expectedGroups(rows)
  const loose = rows.filter((r) => r.group === '-').map((r) => `${r.console}/${r.file}`)

  it('has the groups and the loose names it should', () => {
    expect(expected.length).toBeGreaterThanOrEqual(15)
    expect(loose.length).toBeGreaterThanOrEqual(15)
  })

  it('the desktop finds exactly the expected groups, with the expected copy to keep', () => {
    const got = desktopGroups(rows)
    expect(canon(got)).toEqual(canon(expected.map((e) => ({ members: e.members, keep: e.keep }))))
  })

  it('no name marked as loose is in a group on the desktop', () => {
    const inGroup = new Set(desktopGroups(rows).flatMap((g) => g.members))
    expect(loose.filter((name) => inGroup.has(name))).toEqual([])
    // A name that is not a game (here a .txt) is never a copy, so it is loose by the rules, not by accident.
    expect(rows.filter((r) => !isGameFile(r)).map((r) => r.file)).toContain('Quest (USA).txt')
  })

  describe.skipIf(!linux)('the handheld awk', () => {
    it('finds the same groups and the same copy to keep as the desktop', () => {
      expect(canon(handheldGroups(rows))).toEqual(canon(desktopGroups(rows)))
    })

    it('the same with a preferred region', () => {
      expect(canon(handheldGroups(rows, 'japan'))).toEqual(canon(desktopGroups(rows, 'Japan')))
      expect(canon(handheldGroups(rows, 'europe'))).toEqual(canon(desktopGroups(rows, 'Europe')))
    })

    it('the same with a preferred language, alone and with a region (the language comes first)', () => {
      expect(canon(handheldGroups(rows, '', 'english'))).toEqual(canon(desktopGroups(rows, undefined, 'English')))
      expect(canon(handheldGroups(rows, '', 'french'))).toEqual(canon(desktopGroups(rows, undefined, 'French')))
      expect(canon(handheldGroups(rows, 'japan', 'english'))).toEqual(canon(desktopGroups(rows, 'Japan', 'English')))
    })

    it('a language is never read from a region: (USA) is no language, and the copy with (En,Fr) is kept for English', () => {
      const group = handheldGroups(rows, '', 'english').find((g) => g.members.includes('snes/Lang Game (En,Fr).sfc'))!
      expect(group.keep).toBe('snes/Lang Game (En,Fr).sfc')
      expect(handheldGroups(rows, '', 'japanese').find((g) => g.members.includes('snes/Lang Game (En,Fr).sfc'))!.keep).toBe('')
    })

    it('"one per game" hides nothing when the app cannot choose, and never a copy with a save', () => {
      const tie = [
        { group: 'x', console: 'snes', file: 'Solo (USA).sfc', save: false, keep: false, bytes: 100 },
        { group: 'x', console: 'snes', file: 'Solo (Europe).sfc', save: true, keep: false, bytes: 100 },
        { group: 'x', console: 'snes', file: 'Solo (Japan).sfc', save: true, keep: false, bytes: 100 }
      ]
      expect(handheldRaw(tie, 'usa').filter((l) => l.startsWith('X\t'))).toEqual([])
      // One copy with a save and a region chosen: the copy with the save is kept, the other copy without a save is hidden,
      // and the copy with a save is never hidden.
      const one = [tie[0]!, tie[1]!, { ...tie[2]!, save: false }]
      const hidden = handheldRaw(one, 'europe').filter((l) => l.startsWith('X\t'))
      expect(hidden.some((l) => l.includes('Solo (Japan).sfc'))).toBe(true)
      expect(hidden.some((l) => l.includes('Solo (Europe).sfc'))).toBe(false)
    })

    it('a group where two copies have a save has no copy to keep, on both sides', () => {
      const pair = ['snes/Two Saves (USA).sfc', 'snes/Two Saves (Europe).sfc']
      expect(handheldGroups(rows, 'usa').find((g) => g.members.includes(pair[0]!))!.keep).toBe('')
      expect(desktopGroups(rows, 'USA').find((g) => g.members.includes(pair[0]!))!.keep).toBe('')
    })
  })
})
