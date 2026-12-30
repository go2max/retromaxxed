import { describe, expect, it } from 'vitest'
import { allConsoles } from '../src/core/consoles'
import { contentsFolder, discContentFolder } from '../src/core/game-contents'
import { planImport } from '../src/core/game-import'

/*
 * What is inside decides the console only when it is sure: one kind of game in a zip, a PlayStation disc id.
 * A mix of kinds, or nothing readable, is a question. The pure rules are checked here, then the planner's order.
 */

const consoles = allConsoles()

describe('one kind of game inside a zip', () => {
  it('decides the console when every game in it is the same kind', () => {
    expect(contentsFolder(['Mario.gba'], consoles)).toBe('gba')
    expect(contentsFolder(['Mario.gba', 'Mario (Europe).gba'], consoles)).toBe('gba')
  })

  it('ignores the notes, pictures and hidden files a zip carries', () => {
    expect(contentsFolder(['Mario.gba', 'readme.txt', 'cover.jpg', '.DS_Store', '__MACOSX/._Mario.gba'], consoles)).toBe('gba')
    expect(contentsFolder(['folder/Mario.gba'], consoles)).toBe('gba')
  })

  it('stays a question when two kinds of game are inside', () => {
    expect(contentsFolder(['Mario.gba', 'Zelda.nes'], consoles)).toBeNull()
  })

  it('stays a question when there is no game inside, or the one type is shared by many consoles', () => {
    expect(contentsFolder(['readme.txt'], consoles)).toBeNull()
    expect(contentsFolder([], consoles)).toBeNull()
    expect(contentsFolder(['Game.bin'], consoles)).toBeNull()
  })
})

describe('a disc decides its console from its boot name only when that is a PlayStation id', () => {
  it('reads a PlayStation disc id as PlayStation', () => {
    expect(discContentFolder('SLUS_012.34')).toBe('psx')
    expect(discContentFolder('SCES_000.01')).toBe('psx')
  })

  it('does not guess from anything else', () => {
    expect(discContentFolder(null)).toBeNull()
    expect(discContentFolder('GAME.BIN')).toBeNull()
    expect(discContentFolder('SLUS_12.3')).toBeNull()
  })
})

describe('the planner order: person, then contents, then folder name, one console alone', () => {
  const base = { bytes: 10, text: null, link: false }
  it('contents beat the folder name when several consoles share the type', () => {
    const plan = planImport({
      files: [{ ...base, name: 'Pack.iso', contentFolder: 'psx', folderHint: '3do' }],
      choices: {},
      existing: new Set(),
      freeBytes: 1e12,
      fat: false,
    })
    expect(plan.items[0]!.folder).toBe('psx')
    expect(plan.items[0]!.folderFrom).toBe('contents')
  })

  it('a contents answer that no console for the type accepts is not used', () => {
    const plan = planImport({
      files: [{ ...base, name: 'Game.bin', contentFolder: 'psx' }],
      choices: {},
      existing: new Set(),
      freeBytes: 1e12,
      fat: false,
    })
    expect(plan.items[0]!.status).toBe('needs-choice')
    expect(plan.items[0]!.folder).toBeNull()
  })

  it('the person\'s choice for the type still beats the contents', () => {
    const plan = planImport({
      files: [{ ...base, name: 'Pack.iso', contentFolder: 'psx' }],
      choices: { '.iso': '3do' },
      existing: new Set(),
      freeBytes: 1e12,
      fat: false,
    })
    expect(plan.items[0]!.folderFrom).toBe('your-choice')
  })
})
