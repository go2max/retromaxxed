import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { undoChange } from '../src/core/changes'
import { emulatorChoices } from '../src/core/game-check'
import { lookAtGame, planRecipePatch, tryEmulator, tryRecipePatch, fixedName } from '../src/core/fix-card'
import { applyEmulatorChoice } from '../src/core/game-fix'
import { sha256Hex, type FixRecipe } from '../src/core/fix-recipe'
import type { Drive } from '../src/core/types'

/* Made-up files only. The card is a folder on this computer, shaped like a games partition. */

let base: string
let games: string
let drive: Drive

const GAME = Buffer.from('ABCDEFGHIJKLMNOP', 'latin1')

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'studio-fixcard-'))
  games = join(base, 'EASYROMS')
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
  await rm(base, { recursive: true, force: true })
})

function recipeFor(bytes: Buffer, pieces: { offset: number; hex: string }[]): FixRecipe {
  const out = Buffer.from(bytes)
  for (const p of pieces) Buffer.from(p.hex, 'hex').copy(out, p.offset)
  return {
    format: 'rk3326-fix-recipe',
    version: 1,
    console: 'gba',
    title: 'Made Up Game',
    system: 'other',
    file: { size: bytes.length, sha256: sha256Hex(bytes) },
    brokeAt: 'stage 2',
    why: 'patch',
    emulatorVersion: 'test 1',
    change: { type: 'patch', afterSha256: sha256Hex(out), pieces },
    confirmed: true
  }
}

async function listDir(rel: string): Promise<string[]> {
  return (await readdir(join(games, rel))).sort()
}

describe('look', () => {
  it('reads a game and reports its size and checksum', async () => {
    await writeFile(join(games, 'gba', 'Game.gba'), GAME)
    const r = await lookAtGame(drive, 'gba/Game.gba')
    expect(r.status).toBe('read')
    if (r.status !== 'read') return
    expect(r.size).toBe(GAME.length)
    expect(r.sha256).toBe(createHash('sha256').update(GAME).digest('hex'))
    expect(r.biosMissing).toBe(false)
  })

  it('says a file that reads differently the second time is a card problem, not a fix', async () => {
    await writeFile(join(games, 'gba', 'Game.gba'), GAME)
    let calls = 0
    const r = await lookAtGame(drive, 'gba/Game.gba', async () => {
      calls++
      return calls === 1 ? { size: 16, sha256: 'a'.repeat(64) } : { size: 16, sha256: 'b'.repeat(64) }
    })
    expect(r.status).toBe('differs')
    if (r.status === 'differs') expect(r.reason).toMatch(/card health tool/)
  })

  it('says unreadable for a game that is not on the card, and never says fine', async () => {
    const r = await lookAtGame(drive, 'gba/Missing.gba')
    expect(r.status).toBe('unreadable')
  })

  it('reads a zip file as one file, and marks a damaged zip', async () => {
    await writeFile(join(games, 'gba', 'Bad.zip'), Buffer.from('PK\x03\x04 this is not a real zip', 'latin1'))
    const r = await lookAtGame(drive, 'gba/Bad.zip')
    expect(r.status).toBe('read')
    if (r.status === 'read') expect(r.archiveDamaged).toBe(true)
  })
})

describe('try a patch', () => {
  it('writes a new copy beside the game, leaves the original alone, and undo removes the copy', async () => {
    await writeFile(join(games, 'gba', 'Game.gba'), GAME)
    const recipe = recipeFor(GAME, [{ offset: 1, hex: '5858' }])
    const before = await readFile(join(games, 'gba', 'Game.gba'))

    const out = await tryRecipePatch(drive, 'gba/Game.gba', recipe)
    expect(out.status).toBe('done')
    if (out.status !== 'done') return
    expect(out.name).toBe('Game (fixed).gba')
    expect((await readFile(join(games, 'gba', 'Game.gba'))).equals(before)).toBe(true)
    const copy = await readFile(join(games, 'gba', 'Game (fixed).gba'))
    expect(sha256Hex(copy)).toBe(recipe.change.type === 'patch' ? recipe.change.afterSha256 : '')

    const undo = await undoChange(drive, out.changeId)
    expect(undo.status).toBe('done')
    expect(await listDir('gba')).toEqual(['Game.gba'])
    expect((await readFile(join(games, 'gba', 'Game.gba'))).equals(before)).toBe(true)
  })

  it('patches the very first and the very last byte', async () => {
    await writeFile(join(games, 'gba', 'Game.gba'), GAME)
    const recipe = recipeFor(GAME, [
      { offset: 0, hex: '7a' },
      { offset: GAME.length - 1, hex: '7a' }
    ])
    const out = await tryRecipePatch(drive, 'gba/Game.gba', recipe)
    expect(out.status).toBe('done')
    const copy = await readFile(join(games, 'gba', 'Game (fixed).gba'))
    expect(copy[0]).toBe(0x7a)
    expect(copy[GAME.length - 1]).toBe(0x7a)
  })

  it('refuses a recipe for a different file, and writes nothing', async () => {
    await writeFile(join(games, 'gba', 'Game.gba'), GAME)
    const other = Buffer.from('ABCDEFGHIJKLMNOQ', 'latin1')
    const recipe = recipeFor(other, [{ offset: 1, hex: '58' }])
    const out = await tryRecipePatch(drive, 'gba/Game.gba', recipe)
    expect(out.status).toBe('failed')
    expect(await listDir('gba')).toEqual(['Game.gba'])
  })

  it('refuses when the copy name is already taken, and writes nothing', async () => {
    await writeFile(join(games, 'gba', 'Game.gba'), GAME)
    await writeFile(join(games, 'gba', 'game (FIXED).gba'), 'taken')
    const planned = await planRecipePatch(drive, 'gba/Game.gba', recipeFor(GAME, [{ offset: 1, hex: '58' }]))
    expect(planned.ok).toBe(false)
    expect(await listDir('gba')).toEqual(['Game.gba', 'game (FIXED).gba'])
  })

  it('refuses a patch whose result checksum is wrong, and writes nothing', async () => {
    await writeFile(join(games, 'gba', 'Game.gba'), GAME)
    const recipe = recipeFor(GAME, [{ offset: 1, hex: '58' }])
    if (recipe.change.type !== 'patch') throw new Error('test setup')
    recipe.change.afterSha256 = 'f'.repeat(64)
    const out = await tryRecipePatch(drive, 'gba/Game.gba', recipe)
    expect(out.status).toBe('failed')
    expect(await listDir('gba')).toEqual(['Game.gba'])
  })

  it('names the copy from the game, keeping the extension', () => {
    expect(fixedName('Game.gba')).toBe('Game (fixed).gba')
    expect(fixedName('NoExt')).toBe('NoExt (fixed)')
  })
})

describe('try an emulator (through the fix #175 already offers)', () => {
  it('uses the emulator the checker offers, and undo puts the list back', async () => {
    await mkdir(join(games, 'nes'), { recursive: true })
    const rom = Buffer.alloc(20000, 0x33)
    await writeFile(join(games, 'nes', 'Stuck.nes'), rom)
    const list = '<gameList>\n\t<game><path>./Stuck.nes</path><core>nestopia</core></game>\n</gameList>\n'
    await writeFile(join(games, 'nes', 'gamelist.xml'), list)
    await mkdir(join(games, 'rk3326-studio'), { recursive: true })
    const lines = [0, 1].map((i) => JSON.stringify({ v: 1, t: 1700000000 + i, game: 'nes/Stuck.nes', s: 1, oom: false, log: 'Failed to load content' }))
    await writeFile(join(games, 'rk3326-studio', 'games.jsonl'), lines.join('\n') + '\n')

    const choice = emulatorChoices('nes')[1]!
    const out = await tryEmulator(drive, 'nes/Stuck.nes', choice.emulator, choice.core)
    expect(out.status).toBe('done')
    if (out.status !== 'done' || !out.undoId) return
    expect(await readFile(join(games, 'nes', 'gamelist.xml'), 'utf8')).not.toBe(list)
    await undoChange(drive, out.undoId)
    expect(await readFile(join(games, 'nes', 'gamelist.xml'), 'utf8')).toBe(list)
  })

  it('sets an emulator for a healthy game (no problem offered), and undo puts the list back', async () => {
    await mkdir(join(games, 'nes'), { recursive: true })
    await writeFile(join(games, 'nes', 'Healthy.nes'), Buffer.alloc(20000, 0x22))
    const choice = emulatorChoices('nes')[1]!
    const out = await applyEmulatorChoice(drive, 'nes/Healthy.nes', choice.emulator, choice.core)
    expect(out.status).toBe('done')
    if (out.status !== 'done' || !out.undoId) return
    expect(await readdir(join(games, 'nes'))).toContain('gamelist.xml')
    await undoChange(drive, out.undoId)
    expect(await readdir(join(games, 'nes'))).not.toContain('gamelist.xml')
  })

  it('refuses an emulator the app does not list for the console, for a healthy game', async () => {
    await mkdir(join(games, 'nes'), { recursive: true })
    await writeFile(join(games, 'nes', 'Healthy.nes'), Buffer.alloc(20000, 0x22))
    expect(await applyEmulatorChoice(drive, 'nes/Healthy.nes', 'Made Up', null)).toEqual({ status: 'changed' })
    expect(await readdir(join(games, 'nes'))).toEqual(['Healthy.nes'])
  })

  it('refuses a card file whose size differs from the recipe, before reading it', async () => {
    await writeFile(join(games, 'gba', 'Game.gba'), GAME)
    const recipe = recipeFor(Buffer.alloc(GAME.length + 1, 0x41), [{ offset: 1, hex: '58' }])
    const planned = await planRecipePatch(drive, 'gba/Game.gba', recipe)
    expect(planned).toEqual({ ok: false, reason: 'This is not the exact game file this fix is for, so nothing was changed.' })
  })

  it('does nothing for an emulator the checker does not offer for this game', async () => {
    await writeFile(join(games, 'gba', 'Game.gba'), GAME)
    expect(await tryEmulator(drive, 'gba/Game.gba', 'Not A Real Emulator', null)).toEqual({ status: 'changed' })
  })
})
