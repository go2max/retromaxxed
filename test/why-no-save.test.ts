import { mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile, chmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  checkSaves,
  listGameChoices,
  parseChoices,
  type CardCheck,
  type CardProbe,
  type SaveChoices
} from '../src/core/why-no-save'
import type { Drive } from '../src/core/types'

// The clock at the start of the run. Files written by the tests are stamped with it, so they are never "in the future".
const NOW = Date.now()
const roomy: CardProbe = { freeBytes: async () => 4_000_000_000, readOnly: async () => false }
const ALL: SaveChoices = { what: 'in-game', scope: 'all', gameId: null, switchOff: 'menu', allFail: false }

let root: string
let games: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-why-no-save-'))
  games = join(root, 'card')
  await mkdir(games, { recursive: true })
})

afterEach(async () => {
  // Put back any permissions a test took away, so the folder can be removed.
  await chmod(join(games, 'psx'), 0o755).catch(() => undefined)
  await rm(root, { recursive: true, force: true })
})

/** Writes files under the games folder. A number is a file of that many bytes; a string is its text. */
async function card(files: Record<string, string | number>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const abs = join(games, path)
    await mkdir(join(abs, '..'), { recursive: true })
    await writeFile(abs, typeof content === 'number' ? Buffer.alloc(content, 1) : content)
  }
}

function driveFor(folder: string, overrides: Partial<Drive> = {}): Drive {
  return {
    id: 'test-card',
    name: 'Test card',
    size: 8_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 8_000_000_000, mountPath: folder }],
    ...overrides
  }
}

async function run(choices: SaveChoices, probe: CardProbe = roomy, drive: Drive = driveFor(games)): Promise<CardCheck> {
  const outcome = await checkSaves(drive, choices, probe, NOW)
  if (outcome.status !== 'checked') throw new Error(`Expected a check, got ${outcome.status}`)
  return outcome.result
}

function ids(result: CardCheck): string[] {
  return result.findings.map((f) => f.id)
}

/** Every file's path, size and time, so a change anywhere shows up. */
async function snapshot(folder: string, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const rel = prefix + entry.name
    if (entry.isDirectory()) out.push(rel + '/', ...(await snapshot(join(folder, entry.name), rel + '/')))
    else {
      const info = await stat(join(folder, entry.name))
      out.push(`${rel} ${info.size} ${info.mtimeMs}`)
    }
  }
  return out.sort()
}

describe('a healthy card', () => {
  it('reports no problem found, with what the card cannot show', async () => {
    await card({ 'gba/Pokemon (USA).gba': 1024, 'gba/Pokemon (USA).srm': 8192 })
    const result = await run(ALL)
    expect(result.verdict).toBe('no-problem')
    expect(result.findings).toEqual([])
    expect(result.cannotShow.length).toBeGreaterThanOrEqual(3)
    expect(result.cannotShow.join(' ')).toMatch(/switched off/)
  })

  it('handles a card with no games partition by saying it cannot tell', async () => {
    const drive = driveFor(games, { partitions: [{ label: 'BOOT', filesystem: 'FAT32', size: 1, mountPath: games }] })
    const result = await run(ALL, roomy, drive)
    expect(result.verdict).toBe('cannot-tell')
    expect(result.notes.join(' ')).toMatch(/No readable games partition/)
  })
})

describe('space and the card itself', () => {
  it('reports a full card as full', async () => {
    await card({ 'gba/Pokemon (USA).gba': 1024, 'gba/Pokemon (USA).srm': 8192 })
    const result = await run(ALL, { freeBytes: async () => 2_000_000, readOnly: async () => false })
    expect(result.verdict).toBe('likely-cause')
    expect(ids(result)).toContain('full')
    expect(result.findings.find((f) => f.id === 'full')!.tone).toBe('strong')
  })

  it('reports a read-only card as such, and says nothing was written to test it', async () => {
    await card({ 'gba/Pokemon (USA).gba': 1024 })
    const result = await run(ALL, { freeBytes: async () => 4_000_000_000, readOnly: async () => true })
    const finding = result.findings.find((f) => f.id === 'read-only')
    expect(finding?.tone).toBe('strong')
    expect(finding?.detail).toMatch(/did not write anything/)
  })

  it('says so when the computer does not tell whether the card is read-only', async () => {
    await card({ 'gba/Pokemon (USA).gba': 1024 })
    const result = await run(ALL, { freeBytes: async () => null, readOnly: async () => null })
    expect(result.notes.join(' ')).toMatch(/Couldn't tell whether/)
    expect(result.notes.join(' ')).toMatch(/Couldn't read the free space/)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'lists a folder that cannot be read as a strong finding',
    async () => {
      await card({ 'psx/Crash (USA).srm': 8192, 'psx/Crash (USA).cue': 100 })
      await chmod(join(games, 'psx'), 0o000)
      const result = await run(ALL)
      expect(result.findings.find((f) => f.id === 'unreadable')?.tone).toBe('strong')
      expect(result.verdict).toBe('likely-cause')
    }
  )
})

describe('saves', () => {
  it('lists an empty save with its game name; a hint across all games unless every game fails', async () => {
    await card({ 'gba/Game A (USA).gba': 1024, 'gba/Game A (USA).srm': 0 })
    const hint = await run(ALL)
    expect(hint.findings.find((f) => f.id === 'empty-save')?.tone).toBe('hint')
    expect(hint.verdict).toBe('cannot-tell')
    expect(hint.saves.find((s) => s.title === 'Game A (USA)')?.empty).toBe(true)

    const everyFails = await run({ ...ALL, allFail: true })
    expect(everyFails.findings.find((f) => f.id === 'empty-save')?.tone).toBe('strong')
    expect(everyFails.verdict).toBe('likely-cause')
  })

  it('reports an empty save of the chosen game as strong', async () => {
    await card({ 'gba/Game A (USA).gba': 1024, 'gba/Game A (USA).srm': 0 })
    const result = await run({ ...ALL, scope: 'one', gameId: 'gba/Game A (USA).gba' })
    expect(result.findings.find((f) => f.id === 'empty-save')?.tone).toBe('strong')
    expect(result.verdict).toBe('likely-cause')
  })

  it('reports the same file name in two folders as a possible cause for the chosen game, never a likely cause', async () => {
    await card({ 'gba/Game B (USA).gba': 1024, 'gba/Game B (USA).srm': 8192, 'gba/saves/Game B (USA).srm': 8192 })
    const gameId = 'gba/Game B (USA).gba'
    const result = await run({ ...ALL, scope: 'one', gameId })
    const finding = result.findings.find((f) => f.id === 'same-progress')
    expect(finding?.tone).toBe('possible')
    expect(finding?.detail).toMatch(/gba\/saves\/Game B \(USA\)\.srm/)
    expect(result.verdict).toBe('cannot-tell')
    expect(result.saves.length).toBe(2)
  })

  it('reports a .srm beside a .sav as a possible cause, and only for the chosen game', async () => {
    await card({ 'gba/Game J (USA).gba': 1024, 'gba/Game J (USA).srm': 8192, 'gba/Game J (USA).sav': 8192 })
    const chosen = await run({ ...ALL, scope: 'one', gameId: 'gba/Game J (USA).gba' })
    expect(chosen.findings.find((f) => f.id === 'same-progress')?.tone).toBe('possible')
    expect(chosen.verdict).toBe('cannot-tell')
    const everything = await run(ALL)
    expect(everything.findings.find((f) => f.id === 'same-progress')?.tone).toBe('hint')
  })

  it.each([
    ['a .srm with its .rtc clock file', { 'gba/Game K (USA).srm': 8192, 'gba/Game K (USA).rtc': 16 }],
    ['N64 memory types .eep, .mpk, .sra and .fla', { 'n64/Game L.eep': 512, 'n64/Game L.mpk': 32768, 'n64/Game L.sra': 32768, 'n64/Game L.fla': 131072 }],
    ['PlayStation memory cards 1 and 2', { 'psx/Game M (USA)_1.mcd': 131072, 'psx/Game M (USA)_2.mcd': 131072 }]
  ])('gives no problem found for a normal set: %s', async (_name, files) => {
    const gameFile: Record<string, number> = {}
    for (const save of Object.keys(files)) gameFile[save.replace(/\.[^.\/]+$/, '').replace(/_[12]$/, '') + '.' + (save.startsWith('n64') ? 'n64' : save.startsWith('psx') ? 'cue' : 'gba')] = 1024
    await card({ ...gameFile, ...files })
    for (const scope of [ALL, { ...ALL, scope: 'one' as const, gameId: Object.keys(gameFile)[0]! }]) {
      const result = await run(scope)
      expect(result.findings).toEqual([])
      expect(result.verdict).toBe('no-problem')
    }
  })

  it('does not count numbered save states as two saves', async () => {
    await card({
      'gba/Game C (USA).gba': 1024,
      'gba/Game C (USA).state': 4096,
      'gba/Game C (USA).state1': 4096,
      'gba/Game C (USA).state.auto': 4096
    })
    const result = await run({ ...ALL, what: 'save-state' })
    expect(ids(result)).not.toContain('two-saves')
    expect(result.verdict).toBe('no-problem')
  })

  it('treats an odd size, a future date and a date before 2020 as clues only', async () => {
    await card({ 'gba/Game D (USA).gba': 1024, 'gba/Game D (USA).srm': 1000, 'gba/Game E (USA).gba': 1024, 'gba/Game E (USA).srm': 8192 })
    await utimes(join(games, 'gba/Game D (USA).srm'), new Date(NOW + 365 * 86_400_000), new Date(NOW + 365 * 86_400_000))
    await utimes(join(games, 'gba/Game E (USA).srm'), new Date(Date.UTC(1999, 0, 1)), new Date(Date.UTC(1999, 0, 1)))
    const result = await run(ALL)
    expect(ids(result)).toEqual(expect.arrayContaining(['odd-size', 'strange-date']))
    for (const finding of result.findings) expect(finding.tone).toBe('hint')
    expect(result.verdict).toBe('cannot-tell')
    expect(result.findings.find((f) => f.id === 'strange-date')!.detail).toMatch(/clue, not proof/)
  })

  it('shows a save that may belong to a renamed game as a clue', async () => {
    await card({ 'gba/Pokemon Emerald (USA).gba': 1024, 'gba/Pokemon Emerald (Europe).srm': 8192 })
    const result = await run({ ...ALL, scope: 'all' })
    expect(ids(result)).toContain('renamed')
    expect(result.findings.find((f) => f.id === 'renamed')?.tone).toBe('hint')
  })

  it('reports a save with no game of a similar name, for all games', async () => {
    await card({ 'gba/Pokemon (USA).gba': 1024, 'gba/Ghost Quest.srm': 8192 })
    const result = await run(ALL)
    expect(ids(result)).toContain('orphan-saves')
    expect(result.verdict).toBe('cannot-tell')
  })
})

describe('one chosen game', () => {
  it('reports a zero-byte game file for that game as strong', async () => {
    await card({ 'gba/Empty Cart (USA).gba': 0 })
    const result = await run({ ...ALL, scope: 'one', gameId: 'gba/Empty Cart (USA).gba' })
    expect(result.findings.find((f) => f.id === 'zero-game')?.tone).toBe('strong')
    expect(result.verdict).toBe('likely-cause')
  })

  it('says there is no save for the game, as a clue, and names the game', async () => {
    await card({ 'gba/Game F (USA).gba': 1024 })
    const result = await run({ ...ALL, scope: 'one', gameId: 'gba/Game F (USA).gba' })
    const finding = result.findings.find((f) => f.id === 'no-save')
    expect(finding?.title).toMatch(/Game F \(USA\)/)
    expect(finding?.tone).toBe('hint')
    expect(result.verdict).toBe('cannot-tell')
  })

  it('refuses an id that is not on the card, even one that looks like a path', async () => {
    await card({ 'gba/Game G (USA).gba': 1024 })
    const outcome = await checkSaves(driveFor(games), { ...ALL, scope: 'one', gameId: '../../outside/private.txt' }, roomy, NOW)
    expect(outcome.status).toBe('unknown-game')
  })
})

describe('the window\'s answers', () => {
  it('takes "every game fails" only with all games, and defaults it to off', () => {
    expect(parseChoices({ what: 'in-game', scope: 'all', gameId: null, switchOff: 'menu', allFail: true })?.allFail).toBe(true)
    expect(parseChoices({ what: 'in-game', scope: 'all', gameId: null, switchOff: 'menu' })?.allFail).toBe(false)
    expect(parseChoices({ what: 'in-game', scope: 'one', gameId: 'a.gba', switchOff: 'menu', allFail: true })?.allFail).toBe(false)
    expect(parseChoices({ what: 'in-game', scope: 'all', gameId: null, switchOff: 'menu', allFail: 'yes' })).toBeNull()
  })

  it('accepts only the listed choices', () => {
    expect(parseChoices({ what: 'in-game', scope: 'all', gameId: null, switchOff: 'menu' })).not.toBeNull()
    expect(parseChoices({ what: 'anything', scope: 'all', gameId: null, switchOff: 'menu' })).toBeNull()
    expect(parseChoices({ what: 'in-game', scope: 'one', gameId: null, switchOff: 'menu' })).toBeNull()
    expect(parseChoices({ what: 'in-game', scope: 'all', gameId: 'x'.repeat(301), switchOff: 'menu' })).toBeNull()
    expect(parseChoices(null)).toBeNull()
  })

  it('refuses a drive that is not a handheld card', async () => {
    const outcome = await checkSaves(driveFor(games, { system: true }), ALL, roomy, NOW)
    expect(outcome.status).toBe('refused')
  })

  it('lists the games on the card by title and id', async () => {
    await card({ 'gba/Zelda (USA).gba': 1024, 'gba/Mario (USA).gba': 1024 })
    const list = await listGameChoices(driveFor(games))
    expect(list?.map((g) => g.title)).toEqual(['Mario (USA)', 'Zelda (USA)'])
    expect(list?.[0]?.id).toBe('gba/Mario (USA).gba')
  })
})

describe('stopping and speed', () => {
  it('stops when the signal is aborted, and does not return a partial check', async () => {
    await card({ 'gba/Game N (USA).gba': 1024, 'gba/Game N (USA).srm': 8192 })
    const controller = new AbortController()
    controller.abort()
    await expect(checkSaves(driveFor(games), ALL, roomy, NOW, controller.signal)).rejects.toThrow(/Stopped/)
  })

  it('checks 10,000 games and 3,000 saves, 1,000 of them unmatched', async () => {
    const folders = ['gba', 'psx', 'snes', 'genesis', 'gbc']
    const exts = ['gba', 'cue', 'sfc', 'bin', 'gbc']
    for (const folder of folders) await mkdir(join(games, folder), { recursive: true })
    const writes: Promise<void>[] = []
    for (let i = 0; i < 10_000; i++) {
      const f = i % folders.length
      writes.push(writeFile(join(games, folders[f]!, `Game ${i} (USA).${exts[f]}`), 'x'))
      if (i < 2_000) writes.push(writeFile(join(games, folders[f]!, `Game ${i} (USA).srm`), Buffer.alloc(8192, 1)))
      if (writes.length >= 500) await Promise.all(writes.splice(0))
    }
    for (let i = 0; i < 1_000; i++) writes.push(writeFile(join(games, 'gba', `Ghost Quest ${i}.srm`), Buffer.alloc(8192, 1)))
    await Promise.all(writes)
    const result = await run(ALL)
    expect(result.checked.join(' ')).toMatch(/10,000 games/)
    expect(result.checked.join(' ')).toMatch(/3,000 save files/)
    expect(result.findings.find((f) => f.id === 'orphan-saves')?.title).toMatch(/1,000 save files/)
    expect(result.verdict).toBe('cannot-tell')
  }, 120_000)
})

describe('looking changes nothing', () => {
  it('leaves every file the same after every kind of check', async () => {
    await card({
      'gba/Game H (USA).gba': 1024,
      'gba/Game H (USA).srm': 0,
      'gba/saves/Game H (USA).srm': 8192,
      'psx/Ghost.srm': 1000
    })
    const before = await snapshot(games)
    await run(ALL)
    await run({ ...ALL, what: 'both', switchOff: 'other' })
    await run({ ...ALL, scope: 'one', gameId: 'gba/Game H (USA).gba' })
    expect(await snapshot(games)).toEqual(before)
  })
})
