import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { undoChange } from '../src/core/changes'
import { checkGames, emulatorChoices } from '../src/core/game-check'
import { applyGameFix } from '../src/core/game-fix'
import type { GameFix } from '../src/core/handheld-types'
import type { Drive } from '../src/core/types'

let root: string
let games: string
let drive: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-fix-'))
  games = join(root, 'EASYROMS')
  await mkdir(games, { recursive: true })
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

function noise(length: number, seed = 1): Buffer {
  const out = Buffer.alloc(length)
  let x = seed * 2654435761 + 999
  for (let i = 0; i < length; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff
    out[i] = 1 + (x % 254)
  }
  return out
}

async function put(rel: string, data: Buffer | string): Promise<void> {
  await mkdir(join(games, rel, '..'), { recursive: true })
  await writeFile(join(games, rel), data)
}

async function bytes(rel: string): Promise<Buffer> {
  return readFile(join(games, rel))
}

async function fixFor(gameId: string, kind: GameFix['kind']): Promise<GameFix> {
  const report = await checkGames(drive)
  const problem = report.problems.find((p) => p.gameId === gameId)
  const fix = problem?.fixes.find((f) => f.kind === kind)
  if (!fix) throw new Error(`no ${kind} offered for ${gameId}`)
  return fix
}

describe('switch-emulator', () => {
  it('changes only the emulator and core tags, and undo restores the exact bytes', async () => {
    await put('nes/Stuck.nes', noise(20000))
    const original = [
      '\uFEFF<?xml version="1.0"?>',
      '<!-- the menu list -->',
      '<gameList>',
      '\t<game>',
      '\t\t<path>./Stuck.nes</path>',
      '\t\t<name>Stuck &amp; Stranded</name>',
      '\t\t<emulator>retroarch</emulator>',
      '\t\t<core>nestopia</core>',
      '\t</game>',
      '\t<game><path>./Other.nes</path><core>keep</core></game>',
      '</gameList>',
      ''
    ].join('\r\n')
    await put('nes/gamelist.xml', Buffer.from(original, 'utf8'))
    await writeFile(join(games, 'nes/Stuck.nes'), noise(20000))
    await recordQuickExits(['nes/Stuck.nes', 'nes/Stuck.nes'])

    const fix = await fixFor('nes/Stuck.nes', 'switch-emulator')
    const outcome = await applyGameFix(drive, 'nes/Stuck.nes', fix)
    expect(outcome.status).toBe('done')
    const choice = emulatorChoices('nes')[1]!
    const after = (await bytes('nes/gamelist.xml')).toString('utf8')
    expect(after).toBe(original.replace('<core>nestopia</core>', `<core>${choice.core}</core>`))

    expect(outcome.status === 'done' && outcome.undoId).toBeTruthy()
    const undo = await undoChange(drive, (outcome as { undoId: string }).undoId)
    expect(undo.status).toBe('done')
    expect((await bytes('nes/gamelist.xml')).equals(Buffer.from(original, 'utf8'))).toBe(true)
  })

  it('creates a game list when there is none, and undo removes it again', async () => {
    await put('nes/Stuck.nes', noise(20000))
    await recordQuickExits(['nes/Stuck.nes', 'nes/Stuck.nes'])
    const fix = await fixFor('nes/Stuck.nes', 'switch-emulator')
    const outcome = await applyGameFix(drive, 'nes/Stuck.nes', fix)
    expect(outcome.status).toBe('done')
    const text = (await bytes('nes/gamelist.xml')).toString('utf8')
    expect(text).toContain('<path>./Stuck.nes</path>')
    expect(text).toContain(`<emulator>${emulatorChoices('nes')[1]!.emulator}</emulator>`)
    await undoChange(drive, (outcome as { undoId: string }).undoId)
    await expect(readFile(join(games, 'nes/gamelist.xml'))).rejects.toThrow()
  })

  it('refuses when the game list changed after the check', async () => {
    await put('nes/Stuck.nes', noise(20000))
    await put('nes/gamelist.xml', '<gameList>\n</gameList>\n')
    await recordQuickExits(['nes/Stuck.nes', 'nes/Stuck.nes'])
    const fix = await fixFor('nes/Stuck.nes', 'switch-emulator')
    await writeFile(join(games, 'nes/gamelist.xml'), '<gameList>\n  <!-- changed -->\n</gameList>\n')
    expect(await applyGameFix(drive, 'nes/Stuck.nes', fix)).toEqual({ status: 'changed' })
    expect((await bytes('nes/gamelist.xml')).toString('utf8')).toContain('changed')
  })
})

describe('fix-track-names', () => {
  it('rewrites the sheet text only, and undo restores it byte for byte', async () => {
    await put('dreamcast/Moved/Game.bin', noise(9000, 4))
    const sheet = 'FILE "Game.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n'
    await put('dreamcast/Game.cue', sheet)
    const fix = await fixFor('dreamcast/Game.cue', 'fix-track-names')
    const outcome = await applyGameFix(drive, 'dreamcast/Game.cue', fix)
    expect(outcome.status).toBe('done')
    expect((await bytes('dreamcast/Game.cue')).toString('utf8')).toBe('FILE "Moved/Game.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n')
    expect((await bytes('dreamcast/Moved/Game.bin')).length).toBe(9000)
    await undoChange(drive, (outcome as { undoId: string }).undoId)
    expect((await bytes('dreamcast/Game.cue')).toString('utf8')).toBe(sheet)
  })
})

describe('move-to-folder and set-aside', () => {
  it('moves a game to the folder its header names, and undo puts it back', async () => {
    const data = noise(20000)
    data.set(Buffer.from([0x24, 0xff, 0xae, 0x51, 0x69, 0x9a, 0xa2, 0x21, 0x3d, 0x84, 0x82, 0x0a, 0x84, 0xe4, 0x09, 0xad]), 4)
    await put('gb/Wrong.gb', data)
    await mkdir(join(games, 'gba'))
    const fix = await fixFor('gb/Wrong.gb', 'move-to-folder')
    const outcome = await applyGameFix(drive, 'gb/Wrong.gb', fix)
    expect(outcome.status).toBe('done')
    expect((await bytes('gba/Wrong.gb')).equals(data)).toBe(true)
    await expect(readFile(join(games, 'gb/Wrong.gb'))).rejects.toThrow()
    await undoChange(drive, (outcome as { undoId: string }).undoId)
    expect((await bytes('gb/Wrong.gb')).equals(data)).toBe(true)
    // Undo never removes a console folder, even one it emptied.
    expect((await readdir(join(games, 'gba')))).toEqual([])
  })

  it('sets a damaged game aside, and undo puts it back', async () => {
    await put('nes/Empty.nes', '')
    const fix = await fixFor('nes/Empty.nes', 'set-aside')
    const outcome = await applyGameFix(drive, 'nes/Empty.nes', fix)
    expect(outcome.status).toBe('done')
    await expect(readFile(join(games, 'nes/Empty.nes'))).rejects.toThrow()
    await undoChange(drive, (outcome as { undoId: string }).undoId)
    expect((await bytes('nes/Empty.nes')).length).toBe(0)
  })

  it('refuses a fix that is no longer offered, without touching the card', async () => {
    await put('nes/Empty.nes', '')
    const fix = await fixFor('nes/Empty.nes', 'set-aside')
    await writeFile(join(games, 'nes/Empty.nes'), noise(3000))
    expect(await applyGameFix(drive, 'nes/Empty.nes', fix)).toEqual({ status: 'changed' })
    expect((await bytes('nes/Empty.nes')).length).toBe(3000)
  })
})

/** Writes records saying each game dropped back to the menu (quick exits). */
async function recordQuickExits(games_: string[]): Promise<void> {
  const lines = games_.map((game, i) => JSON.stringify({ v: 1, t: 1700000000 + i, game, s: 1, oom: false, log: 'Failed to load content' }))
  await mkdir(join(games, 'rk3326-studio'), { recursive: true })
  await writeFile(join(games, 'rk3326-studio', 'games.jsonl'), lines.join('\n') + '\n')
}
