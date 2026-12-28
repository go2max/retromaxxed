import { describe, expect, it } from 'vitest'
import { planRename, stemRefusal, type RenameInput } from '../src/core/rename-plan'

const GAMELIST = `<?xml version="1.0"?>
<gameList>
  <game>
    <path>./Game.sfc</path>
    <name>Game</name>
    <image>./downloaded_images/Game.png</image>
    <video>./videos/Game.mp4</video>
  </game>
  <game>
    <path>./Other.sfc</path>
    <name>Other</name>
  </game>
</gameList>`

function base(over: Partial<RenameInput> = {}): RenameInput {
  return {
    arcade: false,
    file: 'Game.sfc',
    newStem: 'Game (USA)',
    matchedAs: 'whole-file',
    files: ['Game.sfc', 'Game.srm', 'Game.state1', 'Game.state.png', 'Game.state.auto', 'Other.sfc', 'gamelist.xml'],
    gamelist: GAMELIST,
    sheets: new Map(),
    ...over
  }
}

describe('planRename: a clean rename', () => {
  it('moves the game, its saves and savestates, and art, all with one plan', () => {
    const plan = planRename(
      base({
        files: [
          'Game.sfc',
          'Game.srm',
          'Game.state1',
          'Game.state.png',
          'Game.state.auto',
          'downloaded_images/Game.png',
          'videos/Game.mp4',
          'Other.sfc',
          'gamelist.xml'
        ]
      })
    )
    expect(plan.ok).toBe(true)
    expect(plan.refusals).toEqual([])
    const moves = plan.moves.map((m) => `${m.from} -> ${m.to}`).sort()
    expect(moves).toEqual(
      [
        'Game.sfc -> Game (USA).sfc',
        'Game.srm -> Game (USA).srm',
        'Game.state.auto -> Game (USA).state.auto',
        'Game.state.png -> Game (USA).state.png',
        'Game.state1 -> Game (USA).state1',
        'downloaded_images/Game.png -> downloaded_images/Game (USA).png',
        'videos/Game.mp4 -> videos/Game (USA).mp4'
      ].sort()
    )
  })

  it('rewrites the gamelist path, picture and video tags, and leaves the name and other entries alone', () => {
    const plan = planRename(base({ files: ['Game.sfc', 'Other.sfc', 'gamelist.xml', 'downloaded_images/Game.png', 'videos/Game.mp4'] }))
    expect(plan.ok).toBe(true)
    const edit = plan.edits.find((e) => e.path === 'gamelist.xml')!
    expect(edit.after).toContain('<path>./Game (USA).sfc</path>')
    expect(edit.after).toContain('<image>./downloaded_images/Game (USA).png</image>')
    expect(edit.after).toContain('<video>./videos/Game (USA).mp4</video>')
    expect(edit.after).toContain('<name>Game</name>')
    expect(edit.after).toContain('<path>./Other.sfc</path>')
  })

  it('rewrites a playlist line that names the file, and nothing else in it', () => {
    const m3u = '# playlist\r\n./Game.sfc\r\nOther.sfc\r\n'
    const plan = planRename(base({ files: ['Game.sfc', 'Other.sfc', 'list.m3u'], gamelist: null, sheets: new Map([['list.m3u', m3u]]) }))
    expect(plan.ok).toBe(true)
    expect(plan.edits).toEqual([{ path: 'list.m3u', before: m3u, after: '# playlist\r\n./Game (USA).sfc\r\nOther.sfc\r\n' }])
  })

  it('says when there is no gamelist, and still plans the file moves', () => {
    const plan = planRename(base({ files: ['Game.sfc'], gamelist: null }))
    expect(plan.ok).toBe(true)
    expect(plan.moves).toHaveLength(1)
    expect(plan.notes.join(' ')).toMatch(/no gamelist\.xml/)
  })

  it('keeps the old extension when the typed name already ends with it', () => {
    const plan = planRename(base({ files: ['Game.sfc'], gamelist: null, newStem: 'Game (USA).SFC' }))
    expect(plan.ok).toBe(true)
    expect(plan.moves[0]!.to).toBe('Game (USA).sfc')
  })

  it('does not treat a save of a different game with a longer name as this game, when that game is there', () => {
    const plan = planRename(base({ files: ['Game.sfc', 'Game 2.sfc', 'Game 2.srm', 'gamelist.xml'], gamelist: null }))
    expect(plan.ok).toBe(true)
    expect(plan.moves.map((m) => m.from)).toEqual(['Game.sfc'])
    expect(plan.notes.join(' ')).toMatch(/Game 2\.srm belongs to another game/)
  })
})

describe('planRename: refusals', () => {
  it('refuses a name that another file already has', () => {
    const plan = planRename(base({ files: ['Game.sfc', 'Game (USA).sfc'], gamelist: null }))
    expect(plan.ok).toBe(false)
    expect(plan.moves).toEqual([])
  })

  it('refuses a name that differs only in capitals from another file', () => {
    const plan = planRename(base({ files: ['Game.sfc', 'game (usa).SFC'], gamelist: null }))
    expect(plan.ok).toBe(false)
  })

  it('refuses a rename that only changes capitals of its own name', () => {
    const plan = planRename(base({ files: ['Game.sfc'], gamelist: null, newStem: 'GAME' }))
    expect(plan.ok).toBe(false)
    expect(plan.refusals[0]).toMatch(/capitals/)
  })

  it('refuses a save or art that already exists under the new name, so nothing is overwritten', () => {
    const plan = planRename(base({ files: ['Game.sfc', 'Game.srm', 'Game (USA).srm'], gamelist: null }))
    expect(plan.ok).toBe(false)
    expect(plan.refusals.join(' ')).toMatch(/Game \(USA\)\.srm|already in use/)
  })

  it('refuses a name the card forbids, and says which kind of problem it is', () => {
    for (const bad of ['a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b', 'a&b', "a'b", 'a\u0001b', 'trailing.', ' lead', '.hidden', 'CON', 'nul', 'com1', '']) {
      const plan = planRename(base({ files: ['Game.sfc'], gamelist: null, newStem: bad }))
      expect(plan.ok, `name ${JSON.stringify(bad)}`).toBe(false)
      expect(plan.refusals.length).toBeGreaterThan(0)
    }
  })

  it('refuses a name longer than 200 characters', () => {
    expect(stemRefusal('x'.repeat(201))).toMatch(/longer/)
    expect(stemRefusal('x'.repeat(200))).toBeNull()
  })

  it('refuses arcade sets, whatever the name', () => {
    const plan = planRename(base({ arcade: true }))
    expect(plan.ok).toBe(false)
    expect(plan.refusals[0]).toMatch(/arcade/i)
  })

  it('refuses an exact match only by archive record or after a header was skipped', () => {
    expect(planRename(base({ matchedAs: 'archive-record' })).ok).toBe(false)
    expect(planRename(base({ matchedAs: 'header-skipped' })).ok).toBe(false)
  })

  it('refuses a part of a multi-file game, and a cue or gdi sheet itself', () => {
    const cue = 'FILE "Game.sfc" BINARY\n  TRACK 01 MODE1/2352'
    const part = planRename(base({ files: ['Game.sfc', 'list.cue'], gamelist: null, sheets: new Map([['list.cue', cue]]) }))
    expect(part.ok).toBe(false)
    expect(part.refusals[0]).toMatch(/multi-file/)
    const sheet = planRename(base({ file: 'list.cue', files: ['list.cue'], gamelist: null, sheets: new Map() }))
    expect(sheet.ok).toBe(false)
  })

  it('refuses when another non-save file has the same name, so the game would be split', () => {
    const plan = planRename(base({ files: ['Game.sfc', 'Game.gb', 'gamelist.xml'], gamelist: null }))
    expect(plan.ok).toBe(false)
    expect(plan.refusals.join(' ')).toMatch(/same name/)
  })

  it('refuses a gamelist that has game entries but none can be read, instead of skipping them', () => {
    const plan = planRename(base({ files: ['Game.sfc'], gamelist: '<gameList><game><path>./Game.sfc' }))
    expect(plan.ok).toBe(false)
    expect(plan.refusals[0]).toMatch(/couldn't be read/)
  })

  it('refuses a path that climbs out of the folder, and a file that is no longer there', () => {
    expect(planRename(base({ file: '../Game.sfc', files: ['../Game.sfc'] })).ok).toBe(false)
    expect(planRename(base({ files: ['Other.sfc'] })).ok).toBe(false)
    expect(planRename(base({ files: ['Game.sfc', '..\\evil.sfc'] })).ok).toBe(false)
  })
})

describe('planRename: no writing, and stays fast', () => {
  it('does not change the input it was given', () => {
    const input = base({ files: ['Game.sfc', 'Game.srm'], gamelist: null })
    const snapshot = JSON.stringify({ ...input, sheets: [...input.sheets] })
    planRename(input)
    expect(JSON.stringify({ ...input, sheets: [...input.sheets] })).toBe(snapshot)
  })

  it('plans a rename in a folder of 10,000 games quickly', () => {
    const files: string[] = []
    for (let i = 0; i < 10_000; i++) files.push(`Game ${i}.sfc`, `Game ${i}.srm`)
    files.push('Game.sfc')
    const started = Date.now()
    const plan = planRename(base({ files, gamelist: null }))
    expect(plan.ok).toBe(true)
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it('a longer name is refused and named when no game with that name is there, both ways round', () => {
    // Renaming the shorter game: the longer one's save must not come along, and it is unclear, so refuse.
    const pairs: [string, string, string][] = [
      ['Super Mario Bros', 'Super Mario Bros. 3.srm', 'Super Mario Bros. 3'],
      ['Mario', 'Mario_2.srm', 'Mario_2'],
      ['Dr', 'Dr. Mario.srm', 'Dr. Mario'],
      ['Game', 'Game_1.mcd', 'Game_1'],
      ['Game', 'Game_2.mcd', 'Game_2']
    ]
    for (const [stem, save, other] of pairs) {
      const game = `${stem}.sfc`
      const refused = planRename({ ...base({ file: game, newStem: `${stem} X`, files: [game, save], gamelist: null }) })
      expect(refused.ok, save).toBe(false)
      expect(refused.refusals.join(' '), save).toContain(save)
      // With the other game present, its save stays, and this game moves on its own.
      const kept = planRename({ ...base({ file: game, newStem: `${stem} X`, files: [game, save, `${other}.sfc`], gamelist: null }) })
      expect(kept.ok, save).toBe(true)
      expect(kept.moves.map((m) => m.from), save).toEqual([game])
    }
  })

  it('moves the savestate picture with its state, and the memory-card save of this exact stem', () => {
    const plan = planRename(base({ file: 'Game.sfc', files: ['Game.sfc', 'Game.state1', 'Game.state1.png', 'Game.mcd'], gamelist: null }))
    expect(plan.ok).toBe(true)
    const moves = plan.moves.map((m) => m.to).sort()
    expect(moves).toEqual(['Game (USA).mcd', 'Game (USA).sfc', 'Game (USA).state1', 'Game (USA).state1.png'].sort())
  })

  it('keeps a picture in place when another game of the same stem sits in another folder, and says so', () => {
    const plan = planRename(
      base({
        file: 'Game.sfc',
        files: ['Game.sfc', 'Hacks/Game.sfc', 'downloaded_images/Game.png', 'gamelist.xml'],
        gamelist: '<gameList><game><path>./Game.sfc</path><image>./downloaded_images/Game.png</image></game></gameList>'
      })
    )
    expect(plan.ok).toBe(true)
    expect(plan.moves.map((m) => m.from)).toEqual(['Game.sfc'])
    expect(plan.edits[0]!.after).toContain('<image>./downloaded_images/Game.png</image>')
    expect(plan.notes.join(' ')).toMatch(/stays where it is/)
  })

  it('keeps a picture in place when another gamelist entry points at it, even across capitals in folder names', () => {
    const gamelist =
      '<gameList><game><path>./Game.sfc</path><image>./images/Game.png</image></game>' +
      '<game><path>./Hacks/Other.sfc</path><image>./IMAGES/game.png</image></game></gameList>'
    const plan = planRename(base({ file: 'Game.sfc', files: ['Game.sfc', 'images/Game.png', 'Hacks/Other.sfc'], gamelist }))
    expect(plan.ok).toBe(true)
    expect(plan.moves.map((m) => m.from)).toEqual(['Game.sfc'])
    expect(plan.edits[0]!.after).toContain('<image>./images/Game.png</image>')
  })
})
