import { describe, expect, it } from 'vitest'
import { allConsoles } from '../src/core/consoles'
import { planImport } from '../src/core/game-import'
import {
  consoleForFolderName,
  isDroppedGame,
  isOnCard,
  isPlainAbsolute,
  leftOutLine,
  leftOutName,
  MAX_DROP_DEPTH,
  MAX_DROP_ENTRIES,
  MAX_DROP_FILES,
  parseDropPaths,
  walkDrop,
  type DropIo,
} from '../src/core/games-drop'

/*
 * The drop check, the folder walk with its limits, the console by folder name, and the planner's use of that name.
 * The walk gets a fake computer: a map of folders, so no real file is read and the limits can be tested at scale.
 */

const consoles = allConsoles()
const usable = (name: string) => /\.(gba|bin|zip|cue|iso|txt)$/i.test(name)

/** A fake computer: `dirs` maps a folder path to its entries. Anything not listed is missing. */
function fakeIo(dirs: Record<string, string[]>, kinds: Record<string, 'file' | 'dir' | 'link' | 'other'> = {}): DropIo {
  return {
    async lstat(path) {
      if (path in kinds) return { kind: kinds[path]! }
      if (path in dirs) return { kind: 'dir' }
      if (path.includes('/')) return { kind: 'file' }
      return null
    },
    async readdir(path) {
      return dirs[path] ?? null
    },
  }
}

describe('drop check: what is accepted from a drop', () => {
  it('refuses anything that is not a list, or an empty one', () => {
    expect(parseDropPaths(undefined).ok).toBe(false)
    expect(parseDropPaths('/games/a.gba').ok).toBe(false)
    expect(parseDropPaths({ 0: '/a' }).ok).toBe(false)
    expect(parseDropPaths([]).ok).toBe(false)
  })

  it('refuses a list longer than the limit, and accepts one exactly at it', () => {
    const list = Array.from({ length: MAX_DROP_ENTRIES + 1 }, (_, i) => `/games/${i}.gba`)
    expect(parseDropPaths(list)).toEqual({ ok: false, reason: `Drop ${MAX_DROP_ENTRIES} things or fewer at a time.` })
    expect(parseDropPaths(list.slice(0, MAX_DROP_ENTRIES)).ok).toBe(true)
  })

  it('refuses the whole list when one entry is bad, with one sentence', () => {
    for (const bad of [42, null, '', 'games/a.gba', '/games/../etc/a.gba', '/games/a\0.gba', 'C:games\\a.gba', '/games/a\n.gba']) {
      const r = parseDropPaths(['/games/ok.gba', bad])
      expect(r.ok, String(bad)).toBe(false)
    }
  })

  it('accepts plain absolute paths: posix, Windows drive, and a network share', () => {
    expect(isPlainAbsolute('/media/games/a.gba')).toBe(true)
    expect(isPlainAbsolute('C:\\Users\\me\\Games\\a.gba')).toBe(true)
    expect(isPlainAbsolute('d:/roms/a.gba')).toBe(true)
    expect(isPlainAbsolute('\\\\server\\share\\a.gba')).toBe(true)
    expect(isPlainAbsolute('/games/a..b.gba')).toBe(true)
  })

  it('refuses a path that is on the card, or is the card, whatever the slashes or case', () => {
    expect(isOnCard('/mnt/card/gba/mario.gba', ['/mnt/card'])).toBe(true)
    expect(isOnCard('/mnt/card', ['/mnt/card/'])).toBe(true)
    expect(isOnCard('D:\\ROMS\\gba\\mario.gba', ['d:/roms'])).toBe(true)
    expect(isOnCard('/mnt/cardboard/a.gba', ['/mnt/card'])).toBe(false)
    expect(isOnCard('/home/me/a.gba', ['/mnt/card'])).toBe(false)
    expect(isOnCard('/home/me/a.gba', [''])).toBe(true)
  })
})

describe('folder walk: limits and what is left out', () => {
  it('walks folders and files, and counts hidden, macOS and system files once each', () => {
    expect(leftOutName('.DS_Store')).toBe('hidden or system files')
    expect(leftOutName('__MACOSX')).toBe('hidden or system files')
    expect(leftOutName('Thumbs.db')).toBe('hidden or system files')
    expect(leftOutName('Mario.gba')).toBeNull()
  })

  it('leaves out links, devices, unreadable entries and files no console uses, and says so in one line', async () => {
    const io = fakeIo(
      { '/c/pack': ['.DS_Store', 'Mario.gba', 'link.gba', 'dev', 'readme.pdf', 'bad.gba'], '/c/pack/bad.gba': [] },
      { '/c/pack/link.gba': 'link', '/c/pack/dev': 'other' }
    )
    const r = await walkDrop(['/c/pack'], io, consoles, usable)
    expect(r.files.map((f) => f.name)).toEqual(['Mario.gba'])
    const byReason = Object.fromEntries(r.leftOut.map((l) => [l.reason, l.count]))
    expect(byReason['hidden or system files']).toBe(1)
    expect(byReason['links, which are never followed']).toBe(1)
    expect(byReason['devices and other special files']).toBe(1)
    expect(byReason['files that are not games']).toBe(1)
    expect(leftOutLine(r.leftOut)).toBe('4 other files are left alone.')
  })

  it('notes, covers and programs are not games, except in the folder of a console that uses them', () => {
    const folders = (ext: string) => ({ '.txt': ['onscripter'], '.png': ['pico-8/carts'], '.exe': ['dos'], '.gba': ['gba'], '.md': ['genesis'] })[ext] ?? []
    const game = (name: string, hint: string | null = null) => isDroppedGame(name, hint, folders)
    expect([game('notes.txt'), game('cover.png', 'gba'), game('setup.exe'), game('readme.md'), game('LICENSE')]).toEqual([false, false, false, false, false])
    expect([game('story.txt', 'onscripter'), game('GAME.EXE', 'dos'), game('Mario.gba'), game('Sonic.md')]).toEqual([true, true, true, true])
  })

  it('does not walk deeper than the depth limit, and counts the folders it skips', async () => {
    const dirs: Record<string, string[]> = {}
    let path = '/c/deep'
    dirs[path] = []
    for (let d = 1; d <= MAX_DROP_DEPTH + 2; d++) {
      const next = `${path}/d${d}`
      dirs[path] = [...dirs[path]!, `d${d}`, ...(d === 1 ? [] : [])]
      dirs[next] = [`g${d}.gba`]
      path = next
    }
    const r = await walkDrop(['/c/deep'], fakeIo(dirs), consoles, usable)
    expect(r.files.length).toBeLessThan(MAX_DROP_DEPTH + 2)
    expect(r.files.length).toBeGreaterThan(0)
    expect(r.leftOut.some((l) => l.reason === 'folders nested too deeply')).toBe(true)
  })

  it('stops at the file limit, marks it, and never returns more files than the limit', async () => {
    const names = Array.from({ length: MAX_DROP_FILES + 5 }, (_, i) => `g${i}.gba`)
    const r = await walkDrop(['/c/big'], fakeIo({ '/c/big': names }), consoles, usable)
    expect(r.files).toHaveLength(MAX_DROP_FILES)
    expect(r.stoppedAtLimit).toBe(true)
    expect(r.leftOut.some((l) => l.reason.startsWith('more than'))).toBe(true)
  })

  it('reports nothing left out for a clean folder, and no line', async () => {
    const r = await walkDrop(['/c/clean'], fakeIo({ '/c/clean': ['a.gba'] }), consoles, usable)
    expect(r.leftOut).toEqual([])
    expect(leftOutLine(r.leftOut)).toBeNull()
  })

  it('counts a file that cannot be read as "couldn\'t be read", not as fine', async () => {
    const io = fakeIo({ '/c/x': ['gone.gba'] })
    io.lstat = async () => null
    const r = await walkDrop(['/c/x'], io, consoles, usable)
    expect(r.files).toEqual([])
    expect(r.leftOut).toEqual([{ reason: "files that couldn't be read", count: 1 }])
  })
})

describe('console by folder name', () => {
  it('reads a folder named for a console, by its short folder name or its long name', () => {
    expect(consoleForFolderName('gba', consoles)).toBe('gba')
    expect(consoleForFolderName('GBA', consoles)).toBe('gba')
    expect(consoleForFolderName('Game Boy Advance', consoles)).toBe('gba')
    expect(consoleForFolderName('nonsense folder', consoles)).toBeNull()
    expect(consoleForFolderName('', consoles)).toBeNull()
  })

  it('gives a file the console of the nearest folder above it that names one', async () => {
    const io = fakeIo({
      '/c/pack': ['psx', 'other'],
      '/c/pack/psx': ['Game.bin'],
      '/c/pack/other': ['gba', 'Thing.bin'],
      '/c/pack/other/gba': ['Mario.gba'],
    })
    const r = await walkDrop(['/c/pack'], io, consoles, usable)
    const hint = Object.fromEntries(r.files.map((f) => [f.name, f.folderHint]))
    expect(hint['Game.bin']).toBe('psx')
    expect(hint['Thing.bin']).toBeNull()
    expect(hint['Mario.gba']).toBe('gba')
  })
})

describe('console by folder name decides between consoles that share a file type', () => {
  const base = { bytes: 10, text: null, link: false }
  it('uses the folder name when several consoles use the type', () => {
    const plan = planImport({
      files: [{ ...base, name: 'Game.bin', folderHint: '3do' }],
      choices: {},
      existing: new Set(),
      freeBytes: 1e12,
      fat: false,
    })
    expect(plan.items[0]!.folder).toBe('3do')
    expect(plan.items[0]!.folderFrom).toBe('folder-name')
    expect(plan.items[0]!.status).toBe('ready')
  })

  it('still asks when there is no folder name, one question per file type', () => {
    const plan = planImport({
      files: [
        { ...base, name: 'A.bin' },
        { ...base, name: 'B.bin' },
      ],
      choices: {},
      existing: new Set(),
      freeBytes: 1e12,
      fat: false,
    })
    expect(plan.items.every((i) => i.status === 'needs-choice')).toBe(true)
    expect(plan.needChoice).toHaveLength(1)
    expect(plan.needChoice[0]!.files).toBe(2)
  })

  it('the person\'s choice for the type beats the folder name', () => {
    const plan = planImport({
      files: [{ ...base, name: 'Game.bin', folderHint: 'advision' }],
      choices: { '.bin': '3do' },
      existing: new Set(),
      freeBytes: 1e12,
      fat: false,
    })
    expect(plan.items[0]!.folder).toBe('3do')
    expect(plan.items[0]!.folderFrom).toBe('your-choice')
    expect(plan.items[0]!.folder).not.toBe('advision')
  })
})
