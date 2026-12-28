import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, truncate, utimes } from 'node:fs/promises'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cardOf, cleanup, makeCard, paramSfo, put, type CardFixture } from './saves-helpers'
import { caseClashes, readSaves, readSfoTitle, saveStem, groupOf } from '../src/core/save-list'

/** True when this disk tells "PROBE.TXT" from "probe.txt" apart. Windows and macOS usually don't, so the case test is skipped there, visibly. */
function diskIsCaseSensitive(): boolean {
  const dir = join(tmpdir(), `case-probe-${process.pid}`)
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'probe.txt'), '')
    return !existsSync(join(dir, 'PROBE.TXT'))
  } catch {
    return false
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const caseSensitiveDisk = diskIsCaseSensitive()

let fx: CardFixture

function byKey(listing: Awaited<ReturnType<typeof readSaves>>) {
  return new Map(listing.saves.map((s) => [`${s.folder}/${s.group}`, s]))
}

beforeEach(async () => {
  fx = await makeCard()
})

afterEach(async () => {
  await cleanup(fx.root)
})

describe('readSaves', () => {
  it('lists each save under its game, with its kind in words', async () => {
    await put(fx.games, 'gba/Zelda (USA).gba', 'rom')
    await put(fx.games, 'gba/Zelda (USA).srm', 'save-data')
    await put(fx.games, 'psx/Crash.cue', 'cue')
    await put(fx.games, 'psx/Crash.bin', 'bin')
    await put(fx.games, 'psx/Crash.mcr', 'memory-card-bytes')
    await put(fx.games, 'gba/Zelda (USA).state1', 'state')
    await put(fx.games, 'gba/Zelda (USA).state1.png', 'picture')

    const listing = await readSaves(fx.drive)
    const found = byKey(listing)
    const zelda = found.get('gba/Zelda (USA).srm')!
    expect(zelda.game).toBe('Zelda (USA)')
    expect(zelda.kind).toBe('in-game')
    expect(zelda.files.map((f) => f.rel).sort()).toEqual(['Zelda (USA).srm'])
    const state = found.get('gba/Zelda (USA).state1')!
    expect(state.kind).toBe('save-state')
    expect(state.files.map((f) => f.rel).sort()).toEqual(['Zelda (USA).state1', 'Zelda (USA).state1.png'])
    expect(state.game).toBe('Zelda (USA)')
    const card = listing.saves.find((s) => s.kind === 'memory-card')!
    expect(card.consoleName).toBe('PlayStation')
    // The memory card belongs to the game whose disc is on the card.
    expect(card.game).toBe('Crash')
    expect(listing.saves.every((s) => s.state === 'ok')).toBe(true)
  })

  it('groups a save state with its picture as one save', async () => {
    await put(fx.games, 'gba/Metroid.state', 'state-bytes')
    await put(fx.games, 'gba/Metroid.state.png', 'png-bytes')
    const listing = await readSaves(fx.drive)
    const states = listing.saves.filter((s) => s.kind === 'save-state')
    expect(states).toHaveLength(1)
    expect(states[0]!.files).toHaveLength(2)
  })

  it('reads a PSP save folder as one save, titled from PARAM.SFO, and falls back to the folder name', async () => {
    await put(fx.games, 'psp/PSP/SAVEDATA/ULUS10160/PARAM.SFO', paramSfo('Monster Hunter Freedom'))
    await put(fx.games, 'psp/PSP/SAVEDATA/ULUS10160/DATA.BIN', 'data')
    await put(fx.games, 'psp/PSP/SAVEDATA/ULUS10160/ICON0.PNG', 'icon')
    await put(fx.games, 'psp/PSP/SAVEDATA/ULUS99999/DATA.BIN', 'no sfo here')
    const listing = await readSaves(fx.drive)
    const psp = listing.saves.filter((s) => s.kind === 'psp-save')
    expect(psp).toHaveLength(2)
    const titled = psp.find((s) => s.group.endsWith('ULUS10160'))!
    expect(titled.game).toBe('Monster Hunter Freedom')
    expect(titled.files).toHaveLength(3)
    const untitled = psp.find((s) => s.group.endsWith('ULUS99999'))!
    expect(untitled.game).toBe('ULUS99999')
  })

  it('shows the same name in two consoles as two saves', async () => {
    await put(fx.games, 'gba/Tetris.srm', 'a')
    await put(fx.games, 'gb/Tetris.srm', 'b')
    const listing = await readSaves(fx.drive)
    const tetris = listing.saves.filter((s) => s.group === 'Tetris.srm')
    expect(tetris.map((s) => s.folder).sort()).toEqual(['gb', 'gba'])
    expect(new Set(tetris.map((s) => s.key)).size).toBe(2)
  })

  it('handles accents, quotes, ampersands, trailing dots and upper-case extensions', async () => {
    await put(fx.games, "gba/Pokémon 'Ruby' & Sapphire..gba", 'rom')
    await put(fx.games, "gba/Pokémon 'Ruby' & Sapphire..srm", 'x')
    await put(fx.games, 'gba/Café.gba', 'rom')
    await put(fx.games, 'gba/Café.SRM', 'y')
    await put(fx.games, 'gba/Lonely.SAV', 'z')
    const listing = await readSaves(fx.drive)
    const titles = listing.saves.map((s) => s.game).filter((t): t is string => t !== null).sort()
    expect(titles).toEqual(['Café', "Pokémon 'Ruby' & Sapphire."])
    expect(listing.saves.every((s) => s.kind === 'in-game')).toBe(true)
    // A save with no game on the card is listed too, with no title.
    expect(listing.saves.find((s) => s.group === 'Lonely.sav')!.game).toBeNull()
  })

  it('marks a 0-byte save and an all-zero save as empty, and a file over the keep limit as too big', async () => {
    await put(fx.games, 'gba/Empty.srm', '')
    await put(fx.games, 'gba/Zeros.srm', Buffer.alloc(64))
    await put(fx.games, 'gba/Real.srm', 'real bytes')
    const big = await put(fx.games, 'gba/Huge.srm', 'x')
    await truncate(big, 65 * 1024 * 1024)
    const listing = await readSaves(fx.drive)
    const found = byKey(listing)
    expect(found.get('gba/Empty.srm')!.state).toBe('empty')
    expect(found.get('gba/Zeros.srm')!.state).toBe('empty')
    expect(found.get('gba/Real.srm')!.state).toBe('ok')
    // Too big to keep here: listed as such, never as unreadable.
    expect(found.get('gba/Huge.srm')!.state).toBe('too-big')
  })

  it.skipIf(!caseSensitiveDisk)('reports two files that differ only in case as unreadable, never trusted', async () => {
    await put(fx.games, 'gba/Mario.srm', 'one')
    await put(fx.games, 'gba/mario.SRM', 'two')
    const listing = await readSaves(fx.drive)
    expect(listing.saves.some((s) => s.state === 'unreadable')).toBe(true)
  })

  it('the rule for names that clash in lower case, tested on a list, on every system', () => {
    const clashes = caseClashes(['Mario.srm', 'mario.SRM', 'Zelda.srm', 'ZELDA.srm', 'Metroid.srm'])
    expect([...clashes].sort()).toEqual(['Mario.srm', 'ZELDA.srm', 'Zelda.srm', 'mario.SRM'].sort())
    expect(caseClashes(['a.srm', 'b.srm']).size).toBe(0)
  })

  it('lists saves on a second games partition with the same path separately', async () => {
    const other = await makeCard('Two cards', 'EEROMS')
    try {
      await put(fx.games, 'gba/Zelda.srm', 'first')
      await put(other.games, 'gba/Zelda.srm', 'second')
      const drive = cardOf('Two parts', [
        { label: 'EASYROMS', mountPath: fx.games },
        { label: 'EEROMS', mountPath: other.games }
      ])
      const listing = await readSaves(drive)
      const keys = listing.saves.map((s) => s.key)
      expect(keys).toContain('easyroms/gba/zelda.srm')
      expect(keys).toContain('eeroms/gba/zelda.srm')
      expect(listing.saves.find((s) => s.partition === 'EEROMS')!.files[0]!.sha256).not.toBe(
        listing.saves.find((s) => s.partition === 'EASYROMS')!.files[0]!.sha256
      )
    } finally {
      await cleanup(other.root)
    }
  })

  it('never follows a link: a link to a save outside the card is not listed', async () => {
    const outside = await put(fx.root, 'outside-secret.srm', 'not on the card')
    const { symlink } = await import('node:fs/promises')
    await mkdir(join(fx.games, 'gba'), { recursive: true })
    try {
      await symlink(outside, join(fx.games, 'gba', 'Link.srm'))
    } catch {
      return // No symlink rights here (Windows). Nothing to check.
    }
    const listing = await readSaves(fx.drive)
    expect(listing.saves.some((s) => s.group === 'Link.srm')).toBe(false)
  })

  it('reads the modified time and the hash of each file', async () => {
    const abs = await put(fx.games, 'gba/Time.srm', 'hello')
    await utimes(abs, new Date(2020, 0, 1), new Date(2020, 0, 1))
    const listing = await readSaves(fx.drive)
    const save = listing.saves.find((s) => s.group === 'Time.srm')!
    expect(save.files[0]!.sha256).toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824')
    expect(save.modifiedMs).toBeGreaterThan(0)
  })

  it('keeps a damaged PARAM.SFO from crashing the reader', () => {
    expect(readSfoTitle(Buffer.from('not an sfo'))).toBeNull()
    const sfo = paramSfo('Good title')
    expect(readSfoTitle(sfo)).toBe('Good title')
    const bad = Buffer.from(sfo)
    bad.writeUInt32LE(999, 16)
    expect(readSfoTitle(bad)).toBeNull()
    const bigValue = Buffer.from(sfo)
    bigValue.writeUInt32LE(0xffffff, 20 + 16 + 4)
    expect(readSfoTitle(bigValue)).toBeNull()
  })

  it('finds the stem and group of save names', () => {
    expect(saveStem('Zelda.state1.png')).toBe('Zelda')
    expect(saveStem('Zelda.state.auto')).toBe('Zelda')
    expect(saveStem('Dr. Mario.srm')).toBe('Dr. Mario')
    expect(groupOf('psp', ['PSP', 'SAVEDATA', 'ULUS1', 'DATA.BIN']).group).toBe('PSP/SAVEDATA/ULUS1')
  })

  it('lists ten thousand games and their saves quickly', async () => {
    const folder = join(fx.games, 'gba')
    await mkdir(folder, { recursive: true })
    const writes: Promise<unknown>[] = []
    for (let i = 0; i < 10_000; i++) {
      writes.push(put(fx.games, `gba/Game ${i}.gba`, 'rom'))
      if (i % 10 === 0) writes.push(put(fx.games, `gba/Game ${i}.srm`, `save ${i}`))
      if (writes.length > 200) await Promise.all(writes.splice(0))
    }
    await Promise.all(writes)
    const started = Date.now()
    const listing = await readSaves(fx.drive)
    const elapsed = Date.now() - started
    expect(listing.saves).toHaveLength(1_000)
    expect(listing.saves.filter((s) => s.game !== null)).toHaveLength(1_000)
    // Generous bound: slow disks and Windows are allowed much more than this.
    expect(elapsed).toBeLessThan(60_000)
  }, 180_000)
})
