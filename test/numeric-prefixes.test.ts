import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { undoChange } from '../src/core/changes'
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

function game(folder: string, fileName: string, title = fileName.replace(/\.[^.]+$/, ''), hasTitleEntry = true): NumberedGame {
  return { id: `${folder}/${fileName}`, folder, fileName, title, hasTitleEntry }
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

  it('drops trailing spaces from the title it returns', () => {
    expect(matchPrefix('0001 Game  ')!.rest).toBe('Game')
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

  it('shows, but does not tick, a game whose title is not in the game list', () => {
    const games = [...numbered('gba', 10).slice(0, 9), game('gba', '0010 Game 10.zip', 'Game 10', false)]
    const plan = planFolder('gba', 'Game Boy Advance', games, { arcade: false })
    const no = plan.candidates.find((c) => c.fileName === '0010 Game 10.zip')
    expect(no?.allowed).toBe(false)
    expect(no?.chosen).toBe(false)
  })

  it('plans a large folder quickly', () => {
    const games = [...numbered('gba', 9_999, (i) => `${String(i).padStart(4, '0')} - Game ${i}.gba`), game('gba', 'Zelda.gba')]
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
    const next = setGameNames(list, new Map([['0001 Super Game.zip', 'Super Game']]))!
    expect(next).not.toBeNull()
    const entries = scanGameList(next)
    expect(entries[0]!.name!.value).toBe('Super Game')
    expect(entries[0]!.path).toBe('0001 Super Game.zip')
    expect(entries[1]!.name).toBeNull()
    expect(next).not.toContain('<name>Other')
  })

  it('escapes the title it writes', () => {
    const next = setGameNames(list, new Map([['0001 Super Game.zip', 'Tom & Jerry <Hi>']]))!
    expect(next).toContain('<name>Tom &amp; Jerry &lt;Hi&gt;</name>')
    expect(scanGameList(next)[0]!.name!.value).toBe('Tom & Jerry <Hi>')
  })

  it('does not add a name where there is none', () => {
    const next = setGameNames(list, new Map([['Other.zip', 'Other']]))!
    expect(next).toBe(list)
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

  it('refuses a request that is not a list of ids', async () => {
    const context = await fakeContext()
    expect(await tool.actions.apply!(context, { picks: 'gba/x.zip' })).toEqual({ status: 'failed', reason: 'other' })
    expect(await tool.actions.apply!(context, null)).toEqual({ status: 'failed', reason: 'other' })
  })

  it('planNumbers returns nothing for a card that is not a handheld card', async () => {
    const plan = await planNumbers({ ...drive, partitions: [] })
    expect(plan.folders).toEqual([])
    expect(plan.note).not.toBeNull()
  })
})
