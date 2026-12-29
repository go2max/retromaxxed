import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listChanges, undoChange } from '../src/core/changes'
import { setGameNames, scanGameList } from '../src/core/gamelist-edit'
import {
  matchPrefix,
  planFolder,
  planNumbers,
  type NumberedGame
} from '../src/core/numeric-prefixes'
import type { Drive } from '../src/core/types'
import { tool } from '../src/main/tools/numeric-prefixes'
import type { ToolContext } from '../src/core/tool-types'

function game(folder: string, fileName: string, title = fileName.replace(/\.[^.]+$/, ''), entry: NumberedGame['entry'] = 'name'): NumberedGame {
  return { id: `${folder}/${fileName}`, folder, fileName, title, entry }
}

/** A folder of n games numbered 1..n in the given style. */
function numbered(folder: string, n: number, style: (i: number) => string = (i) => `${String(i).padStart(4, '0')} Game ${i}.zip`): NumberedGame[] {
  return Array.from({ length: n }, (_, k) => game(folder, style(k + 1)))
}

describe('matchPrefix', () => {
  it.each([
    ['0001 Super Game', 1, 'dash-or-padded'],
    ['012 - Game', 12, 'dash'],
    ['12.Game', 12, 'dot'],
    ['007 - Goldeneye', 7, 'dash']
  ])('finds the number in %s', (stem, number) => {
    const m = matchPrefix(stem)
    expect(m).not.toBeNull()
    expect(m!.number).toBe(number)
    expect(m!.rest).not.toBe('')
  })

  it.each(['1942', '1943', '10-Yard Fight', '2020 Super Baseball', '720 Degrees', '3D WorldRunner', '2.5D Game', '3 Ninjas', '007'])(
    'leaves %s alone',
    (stem) => {
      expect(matchPrefix(stem)).toBeNull()
    }
  )

  it('keeps a real title that starts with a number', () => {
    expect(matchPrefix('0034 1942')!.rest).toBe('1942')
    expect(matchPrefix('0001 007 - Dossier')!.rest).toBe('007 - Dossier')
  })

  it('keeps the rest of the title exactly, trailing spaces included', () => {
    expect(matchPrefix('0001 Game  ')!.rest).toBe('Game  ')
  })
})

describe('planFolder', () => {
  it('takes the numbers off a numbered folder, and keeps a real title', () => {
    const games = [...numbered('gba', 10), game('gba', '0034 1942.zip')]
    const plan = planFolder('gba', 'Game Boy Advance', games, { arcade: false })
    expect(plan.accepted).toBe(true)
    const real = plan.candidates.find((c) => c.fileName === '0034 1942.zip')
    // 34 is far from the run 1..10, so the title's number is treated as doubtful, not chosen.
    expect(real?.after).toBe('1942')
    expect(real?.chosen).toBe(false)
    expect(real?.allowed).toBe(true)
    const first = plan.candidates.find((c) => c.fileName === '0001 Game 1.zip')
    expect(first?.after).toBe('Game 1')
    expect(first?.chosen).toBe(true)
  })

  it('takes a real title that is in the run, such as 0003 1942', () => {
    // Number 3 is the title's own number here, so no other game uses it.
    const games = [...numbered('gba', 10).filter((g) => g.fileName !== '0003 Game 3.zip'), game('gba', '0003 1942.zip')]
    const plan = planFolder('gba', 'Game Boy Advance', games, { arcade: false })
    const real = plan.candidates.find((c) => c.fileName === '0003 1942.zip')
    expect(real?.after).toBe('1942')
    expect(real?.chosen).toBe(true)
  })

  it('changes nothing in a folder of real titles that start with numbers', () => {
    const games = [game('nes', '1942.nes'), game('nes', '1943.nes'), game('nes', '007 Nightfire.nes'), game('nes', '10-Yard Fight.nes'), game('nes', '720 Degrees.nes')]
    const plan = planFolder('nes', 'Nintendo (NES)', games, { arcade: false })
    expect(plan.accepted).toBe(false)
    expect(plan.candidates).toEqual([])
  })

  it('changes nothing when only a few names are numbered', () => {
    const games = [game('nes', '0001 A.nes'), game('nes', '0002 B.nes'), game('nes', 'Zelda.nes'), game('nes', 'Mario.nes'), game('nes', 'Kirby.nes')]
    const plan = planFolder('nes', 'Nintendo (NES)', games, { arcade: false })
    expect(plan.accepted).toBe(false)
  })

  it('changes nothing when the numbers do not run in order', () => {
    const numbers = [5, 900, 17, 400, 2, 1000, 60, 800]
    const games = numbers.map((n) => game('gba', `${String(n).padStart(4, '0')} Game.zip`))
    const plan = planFolder('gba', 'Game Boy Advance', games, { arcade: false })
    expect(plan.accepted).toBe(false)
  })

  it('never changes an arcade folder', () => {
    const plan = planFolder('arcade', 'Arcade', numbered('arcade', 10), { arcade: true })
    expect(plan.accepted).toBe(false)
    expect(plan.candidates).toEqual([])
  })

  it('does not tick two games that would get the same title, and does not allow either', () => {
    const games = [...numbered('gba', 10), game('gba', 'Game 1.zip')]
    const plan = planFolder('gba', 'Game Boy Advance', games, { arcade: false })
    const clash = plan.candidates.find((c) => c.fileName === '0001 Game 1.zip')
    expect(clash?.allowed).toBe(false)
    expect(clash?.chosen).toBe(false)
  })

  it('does not allow two numbered games that would get the same title', () => {
    const games = [...numbered('gba', 10), game('gba', '0011 Same.zip'), game('gba', '0012 Same.zip')]
    const plan = planFolder('gba', 'Game Boy Advance', games, { arcade: false })
    for (const name of ['0011 Same.zip', '0012 Same.zip']) {
      const c = plan.candidates.find((x) => x.fileName === name)
      expect(c?.allowed).toBe(false)
      expect(c?.chosen).toBe(false)
    }
  })

  it('does not allow a game in a folder with no game list, but lists it', () => {
    const games = numbered('gba', 10).map((g) => ({ ...g, entry: 'no-list' as const }))
    const plan = planFolder('gba', 'Game Boy Advance', games, { arcade: false })
    expect(plan.accepted).toBe(true)
    expect(plan.candidates).toHaveLength(10)
    expect(plan.candidates.every((c) => !c.allowed && !c.chosen)).toBe(true)
    expect(plan.candidates[0]!.note).toContain('no game list yet')
  })

  it('allows a game with no <name> or no entry, since its file name is what the handheld shows', () => {
    const games = [...numbered('gba', 9).slice(0, 8), game('gba', '0009 Game 9.zip', '0009 Game 9', 'no-name'), game('gba', '0010 Game 10.zip', '0010 Game 10', 'missing')]
    const plan = planFolder('gba', 'Game Boy Advance', games, { arcade: false })
    const a = plan.candidates.find((c) => c.fileName === '0009 Game 9.zip')
    const b = plan.candidates.find((c) => c.fileName === '0010 Game 10.zip')
    expect(a?.after).toBe('Game 9')
    expect(a?.allowed && a.chosen).toBe(true)
    expect(b?.after).toBe('Game 10')
    expect(b?.allowed && b.chosen).toBe(true)
  })

  it('leaves out a game whose shown title has no matching number (a scraped title)', () => {
    // Files are numbered, but the list shows scraped titles for two of them.
    const games = [
      ...numbered('nes', 8),
      game('nes', '0011 Super Mario Bros 3 (USA).zip', 'Super Mario Bros. 3'),
      game('nes', '0009 Zelda (USA).zip', '0009 Zelda (USA)')
    ]
    const plan = planFolder('nes', 'Nintendo (NES)', games, { arcade: false })
    expect(plan.candidates.find((c) => c.fileName === '0011 Super Mario Bros 3 (USA).zip')).toBeUndefined()
    const zelda = plan.candidates.find((c) => c.fileName === '0009 Zelda (USA).zip')
    expect(zelda?.after).toBe('Zelda (USA)')
    expect(zelda?.chosen).toBe(true)
  })

  it('keeps the rest of a shown title exactly', () => {
    const games = [...numbered('gba', 6), game('gba', '0007 Game 7.zip', '0007 Game 7 (USA) [b]')]
    const plan = planFolder('gba', 'Game Boy Advance', games, { arcade: false })
    expect(plan.candidates.find((c) => c.fileName === '0007 Game 7.zip')?.after).toBe('Game 7 (USA) [b]')
  })

  it('plans a large folder quickly', () => {
    const games = [...numbered('gba', 9_999, (i) => `${String(i).padStart(4, '0')} - Game ${i}.gba`), game('gba', 'Zelda.gba', 'Zelda')]
    const started = Date.now()
    const plan = planFolder('gba', 'Game Boy Advance', games, { arcade: false })
    const took = Date.now() - started
    expect(plan.accepted).toBe(true)
    expect(plan.candidates).toHaveLength(9_999)
    expect(plan.candidates.filter((c) => c.chosen)).toHaveLength(9_999)
    // Generous: this is a sanity check, not a benchmark, so slow disks and shared machines don't fail it.
    expect(took).toBeLessThan(5000)
  })
})

describe('setGameNames', () => {
  const list = [
    '<?xml version="1.0"?>',
    '<gameList>',
    '  <game>',
    '    <path>./0001 Super Game.zip</path>',
    '    <name>0001 Super Game</name>',
    '  </game>',
    '  <game>',
    '    <path>./Other.zip</path>',
    '  </game>',
    '</gameList>',
    ''
  ].join('\n')

  it('changes only the name of the entry that has one', () => {
    const next = setGameNames(list, new Map([['0001 Super Game.zip', 'Super Game']]))!.text
    expect(next).not.toBeNull()
    const entries = scanGameList(next)
    expect(entries[0]!.name!.value).toBe('Super Game')
    expect(entries[0]!.path).toBe('0001 Super Game.zip')
    expect(entries[1]!.name).toBeNull()
    expect(next).not.toContain('<name>Other')
  })

  it('escapes the title it writes', () => {
    const next = setGameNames(list, new Map([['0001 Super Game.zip', 'Tom & Jerry <Hi>']]))!.text
    expect(next).toContain('<name>Tom &amp; Jerry &lt;Hi&gt;</name>')
    expect(scanGameList(next)[0]!.name!.value).toBe('Tom & Jerry <Hi>')
  })

  it('adds a name to an entry that has none, and an entry for a game the list lacks, in one pass', () => {
    const result = setGameNames(list, new Map([['Other.zip', 'Other'], ['New.zip', 'New Game']]))!
    expect(result).not.toBeNull()
    const entries = scanGameList(result.text)
    expect(entries.find((e) => e.path === 'Other.zip')!.name!.value).toBe('Other')
    expect(entries.find((e) => e.path === 'New.zip')!.name!.value).toBe('New Game')
    // The existing named entry is not touched.
    expect(entries.find((e) => e.path === '0001 Super Game.zip')!.name!.value).toBe('0001 Super Game')
    expect(result.paths.sort()).toEqual(['New.zip', 'Other.zip'])
  })

  it('leaves an unreadable entry text as it is, with no crash', () => {
    const odd = '<gameList>\n  <game>\n    <path>./A.zip</path>\n    <name>a&#99999999;b&#x110000;c&#xD800;d&#0;e</name>\n  </game>\n</gameList>\n'
    const entries = scanGameList(odd)
    expect(entries[0]!.name!.value).toBe('a&#99999999;b&#x110000;c&#xD800;d&#0;e')
  })

  it('does not write a list that has no closing tag for new entries', () => {
    expect(setGameNames('<gameList>\n</gameList', new Map([['Missing.zip', 'Missing']]))).toBeNull()
  })

  it('sets 10,000 names in one list quickly', () => {
    const body = Array.from({ length: 10_000 }, (_, i) => `  <game>\n    <path>./${String(i + 1).padStart(5, '0')} G.zip</path>\n    <name>${String(i + 1).padStart(5, '0')} G</name>\n  </game>`).join('\n')
    const text = `<gameList>\n${body}\n</gameList>\n`
    const values = new Map(Array.from({ length: 10_000 }, (_, i) => [`${String(i + 1).padStart(5, '0')} G.zip`, `G ${i + 1}`]))
    const started = Date.now()
    const result = setGameNames(text, values)
    const took = Date.now() - started
    expect(result).not.toBeNull()
    expect(scanGameList(result!.text)).toHaveLength(10_000)
    expect(took).toBeLessThan(5000)
  })
})

describe('the change on a card', () => {
  let root: string
  let games: string
  let drive: Drive

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'studio-numbers-'))
    games = join(root, 'EASYROMS')
    await mkdir(join(games, 'gba'), { recursive: true })
    drive = {
      id: 'test-card',
      name: 'Test card',
      size: 32_000_000_000,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
    }
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  async function fakeContext(): Promise<ToolContext> {
    return {
      drive,
      vault: root,
      signal: new AbortController().signal,
      progress() {},
      async change(task) {
        return task()
      },
      async record() {},
      async askSave() {
        return null
      },
      async askOpen() {
        return []
      }
    }
  }

  it('previews, changes the shown titles in one undoable change, and undo gives back identical files', async () => {
    const names = Array.from({ length: 12 }, (_, i) => `${String(i + 1).padStart(4, '0')} Game ${i + 1}.zip`)
    const entries = names
      .map((n) => `  <game>\n    <path>./${n}</path>\n    <name>${n.replace(/\.zip$/, '')}</name>\n  </game>`)
      .join('\n')
    const list = `<?xml version="1.0"?>\n<gameList>\n${entries}\n</gameList>\n`
    await writeFile(join(games, 'gba', 'gamelist.xml'), list, 'utf8')
    for (const n of names) await writeFile(join(games, 'gba', n), Buffer.from(`rom ${n}`))
    const beforeFiles = await readFile(join(games, 'gba', names[0]!))
    const originalList = await readFile(join(games, 'gba', 'gamelist.xml'))

    const context = await fakeContext()
    const preview = (await tool.actions.preview!(context, undefined)) as {
      folders: { folder: string; candidates: { id: string; after: string; chosen: boolean; allowed: boolean }[] }[]
    }
    const gba = preview.folders.find((f) => f.folder === 'gba')!
    expect(gba.candidates.length).toBe(12)
    const picks = gba.candidates.filter((c) => c.chosen).map((c) => c.id)
    expect(picks.length).toBe(12)

    const result = (await tool.actions.apply!(context, { picks })) as { status: string; changed: number; undoId: string }
    expect(result.status).toBe('done')
    expect(result.changed).toBe(12)

    const after = await readFile(join(games, 'gba', 'gamelist.xml'), 'utf8')
    expect(after).toContain('<name>Game 1</name>')
    expect(after).not.toContain('<name>0001 Game 1</name>')
    // The game files themselves are never renamed.
    expect((await readFile(join(games, 'gba', names[0]!))).equals(beforeFiles)).toBe(true)

    // Pick something that is not in the plan: refused, nothing changes.
    const refused = (await tool.actions.apply!(context, { picks: ['gba/does-not-exist.zip'] })) as { status: string }
    expect(refused.status).toBe('changed')

    // Undo gives back the game list exactly as it was.
    const undone = await undoChange(drive, result.undoId)
    expect(undone.status).toBe('done')
    expect((await readFile(join(games, 'gba', 'gamelist.xml'))).equals(originalList)).toBe(true)
  })

  it('never replaces a scraped title, and adds names for games the list has none for', async () => {
    const names = Array.from({ length: 10 }, (_, i) => `${String(i + 1).padStart(4, '0')} Game ${i + 1}.zip`)
    // Game 3 has a scraped title; game 4 has an entry with no name; game 11 has no entry at all.
    const entries = [
      ...names.filter((n) => !n.startsWith('0003') && !n.startsWith('0004')).map((n) => `  <game>\n    <path>./${n}</path>\n    <name>${n.replace(/\.zip$/, '')}</name>\n  </game>`),
      '  <game>\n    <path>./0003 Game 3.zip</path>\n    <name>Scraped Title Three</name>\n  </game>',
      '  <game>\n    <path>./0004 Game 4.zip</path>\n  </game>'
    ].join('\n')
    await writeFile(join(games, 'gba', 'gamelist.xml'), `<gameList>\n${entries}\n</gameList>\n`, 'utf8')
    for (const n of [...names, '0011 Game 11.zip']) await writeFile(join(games, 'gba', n), 'rom')
    const context = await fakeContext()
    const preview = (await tool.actions.preview!(context, undefined)) as {
      folders: { folder: string; candidates: { id: string; fileName: string; after: string; allowed: boolean; chosen: boolean }[] }[]
    }
    const gba = preview.folders.find((f) => f.folder === 'gba')!
    expect(gba.candidates.find((c) => c.fileName === '0003 Game 3.zip')).toBeUndefined()
    const four = gba.candidates.find((c) => c.fileName === '0004 Game 4.zip')
    expect(four?.after).toBe('Game 4')
    expect(four?.allowed).toBe(true)
    const picks = gba.candidates.filter((c) => c.allowed).map((c) => c.id)
    const result = (await tool.actions.apply!(context, { picks })) as { status: string }
    expect(result.status).toBe('done')
    const after = await readFile(join(games, 'gba', 'gamelist.xml'), 'utf8')
    expect(after).toContain('<name>Scraped Title Three</name>')
    expect(after).toContain('<path>./0004 Game 4.zip</path>\n    <name>Game 4</name>')
  })

  it('refuses a request that is not a list of ids', async () => {
    const context = await fakeContext()
    expect(await tool.actions.apply!(context, { picks: 'gba/x.zip' })).toEqual({ status: 'failed', reason: 'other' })
    expect(await tool.actions.apply!(context, null)).toEqual({ status: 'failed', reason: 'other' })
  })

  it('lists a folder with no gamelist.xml and changes nothing there', async () => {
    await mkdir(join(games, 'nes'), { recursive: true })
    for (const n of ['0001 A.nes', '0002 B.nes', '0003 C.nes']) await writeFile(join(games, 'nes', n), 'rom')
    const context = await fakeContext()
    const preview = (await tool.actions.preview!(context, undefined)) as {
      folders: { folder: string; candidates: { allowed: boolean }[] }[]
    }
    const nes = preview.folders.find((f) => f.folder === 'nes')!
    expect(nes.candidates.length).toBe(3)
    expect(nes.candidates.every((c) => !c.allowed)).toBe(true)
  })

  it('planNumbers returns nothing for a card that is not a handheld card', async () => {
    const plan = await planNumbers({ ...drive, partitions: [] })
    expect(plan.folders).toEqual([])
    expect(plan.note).not.toBeNull()
  })
})

describe('file renames that stop halfway', () => {
  let root: string
  let games: string
  let drive: Drive

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'studio-numbers-halfway-'))
    games = join(root, 'EASYROMS')
    await mkdir(join(games, 'gba'), { recursive: true })
    drive = {
      id: 'test-card',
      name: 'Test card',
      size: 32_000_000_000,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
    }
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('a card pulled out partway: the finished rename stays in History with its own Undo, and the rest is not done', async () => {
    const names = Array.from({ length: 4 }, (_, i) => `${String(i + 1).padStart(4, '0')} Game ${i + 1}.zip`)
    const entries = names.map((n) => `  <game>\n    <path>./${n}</path>\n    <name>${n.replace(/\.zip$/, '')}</name>\n  </game>`).join('\n')
    const listText = `<gameList>\n${entries}\n</gameList>\n`
    await writeFile(join(games, 'gba', 'gamelist.xml'), listText, 'utf8')
    for (const n of names) await writeFile(join(games, 'gba', n), `rom ${n}`)
    const before = await readdir(join(games, 'gba'))

    const records: { title: string; result: string; undo?: string }[] = []
    let calls = 0
    const context: ToolContext = {
      drive,
      vault: root,
      signal: new AbortController().signal,
      progress() {},
      async change(task) {
        calls++
        if (calls === 2) {
          // The card is pulled out just before the second rename and stays out until the apply call has returned.
          await rename(games, `${games}.away`)
          return task()
        }
        return task()
      },
      async record(entry) {
        records.push({ title: entry.title, result: entry.result, undo: entry.undo })
      },
      async askSave() {
        return null
      },
      async askOpen() {
        return []
      }
    }

    const preview = (await tool.actions.preview!(context, { mode: 'files' })) as {
      previewId: string
      folders: { folder: string; candidates: { id: string; allowed: boolean; chosen: boolean }[] }[]
    }
    const picks = preview.folders.find((f) => f.folder === 'gba')!.candidates.filter((c) => c.allowed && c.chosen).map((c) => c.id)
    expect(picks).toHaveLength(4)

    const result = (await tool.actions.apply!(context, { mode: 'files', picks, previewId: preview.previewId })) as {
      status: string
      renamed: number
      stopped: string | null
    }
    // Put the card back only now, after the apply call has finished.
    await rename(`${games}.away`, games)
    expect(result.status).toBe('files')
    // The first rename is done. The second was stopped by the removal, and the loop stopped there.
    expect(result.renamed).toBe(1)
    expect(result.stopped).toContain('taken out partway')
    expect(calls).toBe(2)

    // The log shows the one that was done, with an undo, and the one that failed, with no undo offered.
    expect(records.map((r) => r.result)).toEqual(['done', 'failed'])
    expect(records[0]!.undo).toContain('undo')
    expect(records[1]!.undo).toBeUndefined()

    // The first game is renamed on the card, and its list entry follows it.
    expect(await readdir(join(games, 'gba'))).toContain('Game 1.zip')
    expect(await readdir(join(games, 'gba'))).not.toContain('0001 Game 1.zip')

    // Undo of the finished change brings the card back as it was before the rename.
    const changes = await listChanges(drive)
    const done = changes.filter((c) => c.state === 'done')
    expect(done).toHaveLength(1)
    expect((await undoChange(drive, done[0]!.id)).status).toBe('done')
    expect((await readdir(join(games, 'gba'))).sort()).toEqual([...before].sort())
  })
})
