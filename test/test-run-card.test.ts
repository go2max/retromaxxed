/*
 * "Test this game" on a card: which games get the button, the plain words for each result, and the refusals for
 * ids the window sends. Uses a temporary card folder with real files; no emulator is started here.
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testSystemFor, whyNotTestable, plainWords } from '../src/core/test-run/game-system'
import { gameFileLocation, testCardGame } from '../src/core/test-run/card-test'
import type { Verdict } from '../src/core/test-run/verdict'
import type { Drive } from '../src/core/types'

const FIXTURES = new URL('./fixtures/test-run/', import.meta.url)

function verdict(over: Partial<Verdict>): Verdict {
  return {
    headline: 'picture-changes',
    text: 'x',
    lastChangeFrame: 9 * 60,
    stopsAtFrame: null,
    logo: "can't tell",
    reactsToStartOrA: false,
    pictureChanges: 6,
    framesRun: 3600,
    ...over
  } as Verdict
}

describe('which games get the button', () => {
  it('Game Boy and GBA plain files are testable', () => {
    expect(testSystemFor('gb', 'Tetris.gb')).toBe('gb')
    expect(testSystemFor('gba', 'Zelda.GBA')).toBe('gba')
  })

  it('other consoles, other extensions and zipped games get no button', () => {
    expect(testSystemFor('gbc', 'Pokemon.gbc')).toBeNull()
    expect(testSystemFor('nes', 'Mario.nes')).toBeNull()
    expect(testSystemFor('gb', 'Tetris.zip')).toBeNull()
    expect(testSystemFor('gba', 'Zelda.gb')).toBeNull()
  })

  it('says why a game in a known console has no test', () => {
    expect(whyNotTestable('nes', 'Mario.nes')).toBe("This console can't be tested here")
    expect(whyNotTestable('gb', 'Tetris.zip')).toBe('This game is zipped. Test runs need the plain game file.')
  })
})

describe('the words for a result', () => {
  it('a freeze gives "It stopped after N seconds" with the last picture change', () => {
    const w = plainWords(verdict({ headline: 'stops-here', stopsAtFrame: 12 * 60, lastChangeFrame: 3 * 60 + 30 }), 60)
    expect(w.headline).toBe('It stopped after 12 seconds')
    expect(w.lines).toEqual(['The picture last changed at 4 seconds.'])
  })

  it('a run with no freeze says it kept running for the length of the run', () => {
    const w = plainWords(verdict({ headline: 'starts', lastChangeFrame: null }), 60)
    expect(w.headline).toBe('It started and kept running for the first 60 seconds')
    expect(w.lines).toEqual(['The picture never changed.'])
  })

  it('getting past the title is said after Start or A, and a later stop is still shown', () => {
    const w = plainWords(verdict({ headline: 'stops-here', reactsToStartOrA: true, stopsAtFrame: 19 * 60 }), 60)
    expect(w.headline).toBe('It stopped after 19 seconds')
    expect(w.lines[0]).toBe('It got past the title screen before that.')
  })

  it("can't tell is never called fine or broken", () => {
    const w = plainWords(verdict({ headline: "can't-tell", text: 'Can\'t tell: the core stopped with an error.' }), 60)
    expect(w.headline).toBe("Can't tell")
  })

  it('never says the game works', () => {
    const all = [
      plainWords(verdict({ headline: 'starts' }), 60),
      plainWords(verdict({ headline: 'gets-past-title', reactsToStartOrA: true }), 60),
      plainWords(verdict({ headline: 'stops-here', stopsAtFrame: 600 }), 60)
    ]
    for (const w of all) expect(`${w.headline} ${w.lines.join(' ')}`.toLowerCase()).not.toMatch(/works|working|passed|fine/)
  })
})

describe('the ids the window sends are checked', () => {
  const single = { id: 'c', name: 'c', size: 1, bus: null, removable: true, system: false, partitions: [{ label: 'EASYROMS', filesystem: null, size: 1, mountPath: '/card/games' }] } as Drive
  it('a normal id is a file under the games folder', () => {
    expect(gameFileLocation(single, 'gb/Tetris.gb')).toEqual({ root: '/card/games', relative: ['gb', 'Tetris.gb'] })
  })

  it('empty parts, "." and ".." are refused', () => {
    for (const bad of ['', 'gb/../Tetris.gb', 'gb//x.gb', 'gb/./x.gb', '../x.gb', 'gb\\x.gb', 'gb/x\0.gb']) {
      expect(gameFileLocation(single, bad)).toBeNull()
    }
  })

  it('with two games partitions the first part must be a partition label', () => {
    const two = { ...single, partitions: [{ label: 'EASYROMS', mountPath: '/a' }, { label: 'EEROMS', mountPath: '/b' }] } as unknown as Drive
    expect(gameFileLocation(two, 'EEROMS/gb/x.gb')).toEqual({ root: '/b', relative: ['gb', 'x.gb'] })
    expect(gameFileLocation(two, 'nowhere/gb/x.gb')).toBeNull()
  })
})

describe('a game on a card', () => {
  let root: string
  let drive: Drive

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'rk-card-test-'))
    const games = join(root, 'games')
    await mkdir(join(games, 'gb'), { recursive: true })
    await mkdir(join(games, 'nes'), { recursive: true })
    await copyFile(new URL('gb/title.gb', FIXTURES), join(games, 'gb', 'Title.gb'))
    await writeFile(join(games, 'nes', 'Mario.nes'), 'not a real game')
    await writeFile(join(games, 'gb', 'Zipped.zip'), 'zip bytes')
    await mkdir(join(games, 'gb', 'Folder.gb'))
    drive = {
      id: 'test-card',
      name: 'Test card',
      size: 1,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 1, mountPath: games }]
    }
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const noHarness = { ok: false as const, reason: 'missing' as const, text: 'no harness in this test' }

  it('an id the card does not list is refused before any file is opened', async () => {
    const r = await testCardGame({ drive, gameId: 'gb/Missing.gb', harness: noHarness })
    expect(r).toEqual({ ok: false, text: "That game isn't on this card." })
  })

  it('a game in a console without a test gets the console message', async () => {
    const r = await testCardGame({ drive, gameId: 'nes/Mario.nes', harness: noHarness })
    expect(r).toEqual({ ok: false, text: "This console can't be tested here" })
  })

  it('a zipped game is said to need the plain file', async () => {
    const r = await testCardGame({ drive, gameId: 'gb/Zipped.zip', harness: noHarness })
    expect(r).toEqual({ ok: false, text: 'This game is zipped. Test runs need the plain game file.' })
  })

  it('a folder named like a game is not in the card list, so it is refused', async () => {
    const r = await testCardGame({ drive, gameId: 'gb/Folder.gb', harness: noHarness })
    expect(r).toEqual({ ok: false, text: "That game isn't on this card." })
  })

  it('a game with no harness in this build says so, and nothing else', async () => {
    const r = await testCardGame({ drive, gameId: 'gb/Title.gb', harness: noHarness })
    expect(r).toEqual({ ok: false, text: 'no harness in this test' })
  })
})
