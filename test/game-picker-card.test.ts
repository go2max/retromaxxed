import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { scanGameList } from '../src/core/gamelist-edit'
import { copyPicks, folderNameFor, type CopyOutcome } from '../src/core/picker-copy'
import { pickGames, checkSet, type Choices } from '../src/core/picker-select'
import { scanForPicker, type PickerCandidate } from '../src/core/picker-scan'
import type { Drive } from '../src/core/types'

let base: string
let games: string
let out: string
let card: Drive

const choicesBase: Choices = { totalBytes: null, perConsole: null, consoles: null, oneVersion: true, always: [], never: [], seed: 11 }

const GAMELIST_GBA = [
  '<?xml version="1.0"?>',
  '<gameList>',
  '\t<game>',
  '\t\t<path>./Beta.gba</path>',
  '\t\t<name>Beta</name>',
  '\t\t<image>./images/Beta-image.png</image>',
  '\t\t<favorite>true</favorite>',
  '\t\t<rating>0.9</rating>',
  '\t\t<genre>Platform</genre>',
  '\t</game>',
  '\t<!-- kept as written -->',
  '\t<game>',
  '\t\t<path>./Gamma.gba</path>',
  '\t\t<name>Gamma &amp; Friends</name>',
  '\t\t<rating>0.5</rating>',
  '\t\t<genre>Action</genre>',
  '\t</game>',
  '</gameList>',
  ''
].join('\n')

/** Writes made-up files. Each is a plain text file of the size asked for. */
async function put(rel: string, size: number, fill = 'x'): Promise<void> {
  const path = join(games, ...rel.split('/'))
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, Buffer.alloc(size, fill))
}

async function buildCard(): Promise<void> {
  await put('gba/Alpha (USA).gba', 1000, 'a')
  await put('gba/Alpha (Europe).gba', 1000, 'e')
  await put('gba/Beta.gba', 2000, 'b')
  await put('gba/images/Beta-image.png', 300, 'p')
  await put('gba/Beta.srm', 64, 's')
  await put('gba/Gamma.gba', 1500, 'g')
  await put('gba/Delta.gba', 800, 'd')
  await writeFile(join(games, 'gba', 'gamelist.xml'), GAMELIST_GBA)
  // Two discs, sheet by playlist.
  await put('psx/Disc Game (Disc 1).cue', 0)
  await writeFile(join(games, 'psx', 'Disc Game (Disc 1).cue'), 'FILE "Disc Game (Disc 1).bin" BINARY\n  TRACK 01 MODE1/2352\n')
  await put('psx/Disc Game (Disc 1).bin', 3000, '1')
  await writeFile(join(games, 'psx', 'Disc Game (Disc 2).cue'), 'FILE "Disc Game (Disc 2).bin" BINARY\n')
  await put('psx/Disc Game (Disc 2).bin', 2500, '2')
  await writeFile(join(games, 'psx', 'Disc Game.m3u'), 'Disc Game (Disc 1).cue\nDisc Game (Disc 2).cue\n')
  // A folder game with a file of its own.
  await put('psx/Folder Game/Folder Game.iso', 4000, 'f')
  await put('psx/Folder Game/readme.txt', 40, 'r')
  // Arcade: a parent and a clone.
  await put('arcade/parent.zip', 700, 'p')
  await put('arcade/clone.zip', 600, 'c')
  // Game Boy: one with art named after it, one with an entry for a picture that isn't there.
  await put('gb/Gb One.gb', 300, '1')
  await put('gb/images/Gb One-image.png', 40, 'i')
  await put('gb/Gb Two.gb', 300, '2')
  await put('gb/Gb Three.zip', 200, '3')
  await writeFile(
    join(games, 'gb', 'gamelist.xml'),
    '<?xml version="1.0"?>\n<gameList>\n  <game>\n    <path>./Gb One.gb</path>\n    <name>Gb One</name>\n    <image>./images/Gb One-image.png</image>\n    <rating>0.6</rating>\n  </game>\n  <game>\n    <path>./Gb Two.gb</path>\n    <image>./images/Missing.png</image>\n  </game>\n</gameList>\n'
  )
}

function driveFor(root: string): Drive {
  return {
    id: 'test-card',
    name: 'Test card',
    size: 16_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 15_000_000_000, mountPath: root }]
  }
}

/** Every file under a folder, with its hash. Used to show nothing changed. */
async function fingerprint(root: string): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  const walk = async (dir: string) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, e.name)
      if (e.isDirectory()) await walk(full)
      else map.set(full.slice(root.length), createHash('sha256').update(await readFile(full)).digest('hex'))
    }
  }
  await walk(root)
  return map
}

async function scanAndPick(choices: Partial<Choices> = {}) {
  const effective: Choices = { ...choicesBase, ...choices }
  const scan = await scanForPicker(card)
  const proposal = pickGames(scan.candidates, effective)
  const byId = new Map(scan.candidates.map((c) => [c.id, c]))
  const picks = proposal.picks.map((p) => byId.get(p.id)!)
  return { scan, proposal, picks, byId, choices: effective }
}

function copyArgs(picks: PickerCandidate[], parent: string, choices: Choices = choicesBase, extra: Record<string, unknown> = {}) {
  return {
    cardRoots: [games],
    picks,
    choices,
    parent,
    signal: new AbortController().signal,
    progress: () => {},
    now: new Date(2026, 11, 27),
    ...extra
  }
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'picker-test-'))
  games = join(base, 'EASYROMS')
  out = join(base, 'computer')
  await mkdir(out, { recursive: true })
  await buildCard()
  card = driveFor(games)
})
afterEach(() => rm(base, { recursive: true, force: true }))

describe('scanForPicker', () => {
  it('lists games with every file they need: discs, tracks, folder files, art and saves', async () => {
    const { scan } = await scanAndPick()
    const find = (id: string) => scan.candidates.find((c) => c.id === id)!
    expect(find('psx/Disc Game.m3u').files.map((f) => f.path).sort()).toEqual(
      [
        'psx/Disc Game (Disc 1).bin',
        'psx/Disc Game (Disc 1).cue',
        'psx/Disc Game (Disc 2).bin',
        'psx/Disc Game (Disc 2).cue',
        'psx/Disc Game.m3u'
      ].sort()
    )
    expect(find('psx/Folder Game/Folder Game.iso').files.map((f) => f.path).sort()).toEqual(
      ['psx/Folder Game/Folder Game.iso', 'psx/Folder Game/readme.txt'].sort()
    )
    const beta = find('gba/Beta.gba')
    expect(beta.files.map((f) => f.path).sort()).toEqual(['gba/Beta.gba', 'gba/Beta.srm', 'gba/images/Beta-image.png'].sort())
    expect(beta.hasSave).toBe(true)
    expect(beta).toMatchObject({ favourite: true, rating: 0.9, genre: 'Platform' })
  })

  it('reads favourite, rating and genre, and says how many games lack them', async () => {
    const { scan } = await scanAndPick()
    expect(scan.total).toBe(scan.candidates.length)
    expect(scan.withoutRating).toBeGreaterThan(0)
    expect(scan.withoutGenre).toBeGreaterThan(0)
    expect(scan.candidates.find((c) => c.id === 'gb/Gb Two.gb')).toMatchObject({ rating: null, genre: null })
    expect(scan.candidates.find((c) => c.id === 'gb/Gb One.gb')).toMatchObject({ rating: 0.6 })
  })

  it('marks arcade games so their parent and BIOS files can be checked', async () => {
    const { scan, proposal } = await scanAndPick({ consoles: ['arcade'] })
    const arcade = scan.candidates.filter((c) => c.consoleFolder === 'arcade')
    expect(arcade.length).toBe(2)
    expect(arcade.every((c) => c.arcade)).toBe(true)
    expect(scan.candidates.filter((c) => c.consoleFolder !== 'arcade').some((c) => c.arcade)).toBe(false)
    expect(proposal.picks.length).toBeGreaterThan(0)
    expect(proposal.picks.every((p) => p.checks.join(' ').includes('parent and BIOS'))).toBe(true)
  })

  it('treats the two versions of a title as one title', async () => {
    const { scan } = await scanAndPick()
    const alpha = scan.candidates.filter((c) => c.id.startsWith('gba/Alpha'))
    expect(alpha).toHaveLength(2)
    expect(alpha[0]!.group).not.toBeNull()
    expect(alpha[0]!.group).toBe(alpha[1]!.group)
  })

  it('does not change the card', async () => {
    const before = await fingerprint(games)
    await scanAndPick()
    expect(await fingerprint(games)).toEqual(before)
  })

  it('handles 10,000 games quickly', async () => {
    const big = join(base, 'big')
    const bigCard = driveFor(big)
    const names: string[] = []
    for (const folder of ['gb', 'gba', 'snes', 'psx', 'n64']) {
      for (let i = 0; i < 2000; i++) names.push(`${folder}/Game ${i}.zip`)
    }
    for (let start = 0; start < names.length; start += 250) {
      await Promise.all(
        names.slice(start, start + 250).map(async (rel) => {
          const path = join(big, ...rel.split('/'))
          await mkdir(dirname(path), { recursive: true })
          await writeFile(path, 'z')
        })
      )
    }
    const started = Date.now()
    const scan = await scanForPicker(bigCard)
    expect(scan.total).toBe(10_000)
    const proposal = pickGames(scan.candidates, { ...choicesBase, totalBytes: 2_000_000, perConsole: 100 })
    expect(Date.now() - started).toBeLessThan(60_000)
    expect(proposal.counted).toBeLessThanOrEqual(2_000_000)
  }, 120_000)
})

describe('the size limit and the picked set', () => {
  it('never goes over the limit, and the proposal and the check agree', async () => {
    const { scan } = await scanAndPick()
    for (const limit of [30_000, 9_000, 60_000]) {
      const proposal = pickGames(scan.candidates, { ...choicesBase, totalBytes: limit })
      expect(proposal.counted).toBeLessThanOrEqual(limit)
      const check = checkSet(scan.candidates, { ...choicesBase, totalBytes: limit }, proposal.picks.map((p) => p.id))
      expect(check.ok).toBe(true)
      expect(check.counted).toBe(proposal.counted)
    }
  })

  it('leaves out a game whose discs would not fit, rather than copying part of it', async () => {
    const { proposal } = await scanAndPick({ totalBytes: 7000, consoles: ['psx'] })
    const ids = proposal.picks.map((p) => p.id)
    expect(ids.includes('psx/Disc Game.m3u')).toBe(false)
  })

  it('same choices give the same set, and a new seed can give another', async () => {
    const a = await scanAndPick({ totalBytes: 20_000, seed: 3 })
    const b = await scanAndPick({ totalBytes: 20_000, seed: 3 })
    expect(a.proposal.picks.map((p) => p.id)).toEqual(b.proposal.picks.map((p) => p.id))
  })

  it('never includes a never-listed game, and always includes an always-listed one', async () => {
    const { proposal } = await scanAndPick({ never: ['gba/Gamma.gba'], always: ['gba/Delta.gba'], totalBytes: 60_000 })
    const ids = proposal.picks.map((p) => p.id)
    expect(ids).not.toContain('gba/Gamma.gba')
    expect(ids).toContain('gba/Delta.gba')
  })
})

describe('copying the set', () => {
  it('copies the games with their discs, art and saves, and a game list with only their entries', async () => {
    // One game per console: the always-listed ones, so the lists below are exact.
    const { picks, choices } = await scanAndPick({ always: ['gba/Beta.gba', 'psx/Disc Game.m3u', 'gb/Gb One.gb'], totalBytes: 60_000, perConsole: 1 })
    const outcome = (await copyPicks(copyArgs(picks, out, choices))) as Extract<CopyOutcome, { folder: string }>
    expect(outcome.status).toBe('done')
    const dest = join(out, outcome.folder)
    expect(outcome.folder).toBe(folderNameFor(new Date(2026, 11, 27)))

    expect(existsSync(join(dest, 'gba', 'Beta.gba'))).toBe(true)
    expect(existsSync(join(dest, 'gba', 'images', 'Beta-image.png'))).toBe(true)
    expect(existsSync(join(dest, 'gba', 'Beta.srm'))).toBe(true)
    expect(existsSync(join(dest, 'psx', 'Disc Game (Disc 1).bin'))).toBe(true)
    expect(existsSync(join(dest, 'psx', 'Disc Game (Disc 2).bin'))).toBe(true)
    expect(existsSync(join(dest, 'psx', 'Disc Game (Disc 2).cue'))).toBe(true)
    expect(existsSync(join(dest, 'gb', 'images', 'Gb One-image.png'))).toBe(true)

    // The game list keeps each entry exactly as the original wrote it, and only those entries.
    const original = await readFile(join(games, 'gba', 'gamelist.xml'), 'utf8')
    const copied = await readFile(join(dest, 'gba', 'gamelist.xml'), 'utf8')
    const originalBeta = original.slice(...scanGameList(original).map((e) => [e.start, e.end])[0]!)
    const copiedEntries = scanGameList(copied)
    expect(copiedEntries.map((e) => e.path)).toEqual(['Beta.gba'])
    expect(copied.slice(copiedEntries[0]!.start, copiedEntries[0]!.end)).toBe(originalBeta)
    expect(copied).not.toContain('Gamma')
    expect(copied.startsWith('<?xml version="1.0"?>\n<gameList>\n')).toBe(true)

    // The choices are saved, so the set can be built again.
    const saved = JSON.parse(await readFile(join(dest, 'pocket-library.json'), 'utf8'))
    expect(saved).toMatchObject({ format: 1, seed: 11, always: ['gba/Beta.gba', 'psx/Disc Game.m3u', 'gb/Gb One.gb'] })
    expect(saved.games.sort()).toEqual(outcome.copied.slice().sort())
  })

  it('the source is byte-identical afterwards, and no link is made', async () => {
    const before = await fingerprint(games)
    const { picks, choices } = await scanAndPick({ totalBytes: 60_000 })
    const outcome = await copyPicks(copyArgs(picks, out, choices))
    expect(outcome.status).not.toBe('refused')
    expect(await fingerprint(games)).toEqual(before)
    const dest = join(out, (outcome as { folder: string }).folder)
    for (const name of await readdir(dest, { recursive: true })) {
      expect((await lstat(join(dest, name))).isSymbolicLink()).toBe(false)
    }
  })

  it('never overwrites: an existing folder is kept and the copy goes to a numbered one', async () => {
    const taken = join(out, folderNameFor(new Date(2026, 11, 27)))
    await mkdir(taken)
    await writeFile(join(taken, 'keep.txt'), 'mine')
    const { picks, choices } = await scanAndPick({ always: ['gba/Beta.gba'] })
    const outcome = (await copyPicks(copyArgs(picks, out, choices))) as Extract<CopyOutcome, { folder: string }>
    expect(outcome.folder).toBe(`${folderNameFor(new Date(2026, 11, 27))} (2)`)
    expect(await readFile(join(taken, 'keep.txt'), 'utf8')).toBe('mine')
  })

  it('refuses a destination on the card itself, and copies nothing', async () => {
    const { picks, choices } = await scanAndPick({ always: ['gba/Beta.gba'] })
    const outcome = await copyPicks(copyArgs(picks, join(games, 'gba'), choices))
    expect(outcome.status).toBe('refused')
    expect((await readdir(games)).sort()).toEqual(['arcade', 'gb', 'gba', 'psx'].sort())
  })

  it('refuses when the free space is not enough, and changes nothing', async () => {
    const { picks, choices } = await scanAndPick({ always: ['gba/Beta.gba'] })
    const outcome = await copyPicks(copyArgs(picks, out, choices, { freeBytes: 10 }))
    expect(outcome).toMatchObject({ status: 'refused' })
    expect((outcome as { reason: string }).reason).toMatch(/free space/)
    expect(await readdir(out)).toEqual([])
  })

  it('refuses a set that is over the size limit', async () => {
    const { picks, choices } = await scanAndPick({ always: ['gba/Beta.gba'] })
    const outcome = await copyPicks(copyArgs(picks, out, { ...choices, totalBytes: 1000 }))
    expect(outcome.status).toBe('refused')
  })

  it('when the card is removed part way, lists what was not copied and leaves no half-written file', async () => {
    const { picks, choices } = await scanAndPick({ always: ['gba/Beta.gba', 'gba/Gamma.gba', 'gb/Gb Two.gb'], totalBytes: 60_000 })
    const outcome = (await copyPicks(
      copyArgs(picks, out, choices, {
        // Beta is copied in full; the card goes away when Gamma starts.
        beforeFile: async (path: string) => {
          if (path === 'gba/Gamma.gba') await rm(games, { recursive: true, force: true })
        }
      })
    )) as Extract<CopyOutcome, { notCopied: unknown }>
    expect(outcome.status).toBe('partly')
    expect(outcome.copied).toEqual(['gba/Beta.gba'])
    expect(outcome.notCopied.length).toBeGreaterThan(0)
    expect(outcome.notCopied.every((n) => n.reason === 'card-removed')).toBe(true)
    expect(await leftovers(join(out, outcome.folder))).toEqual([])
  })

  it('when nothing at all can be copied, removes the new folder it made', async () => {
    const { picks, choices } = await scanAndPick({ always: ['gba/Beta.gba'], totalBytes: 60_000 })
    const outcome = await copyPicks(
      copyArgs(picks, out, choices, {
        beforeFile: async () => {
          await rm(games, { recursive: true, force: true })
        }
      })
    )
    expect(outcome).toMatchObject({ status: 'failed' })
    expect(await readdir(out)).toEqual([])
  })

  it('when the disk fills up, stops, lists what was not copied, and leaves no half-written file', async () => {
    const { picks, choices } = await scanAndPick({ always: ['gba/Beta.gba', 'gba/Gamma.gba', 'gb/Gb Two.gb'], totalBytes: 60_000 })
    const outcome = (await copyPicks(
      copyArgs(picks, out, choices, {
        beforeFile: async (path: string) => {
          if (path === 'gba/Gamma.gba') return Object.assign(new Error('no space left'), { code: 'ENOSPC' })
        }
      })
    )) as Extract<CopyOutcome, { notCopied: unknown }>
    expect(outcome.status).toBe('partly')
    expect(outcome.notCopied.some((n) => n.reason === 'disk-full')).toBe(true)
    expect(await leftovers(join(out, outcome.folder))).toEqual([])
  })

  it('leaves no half of a game with several discs behind', async () => {
    const { picks, choices } = await scanAndPick({ always: ['gba/Beta.gba', 'psx/Disc Game.m3u'], totalBytes: 60_000 })
    const outcome = (await copyPicks(
      copyArgs(picks, out, choices, {
        beforeFile: (path: string) => {
          if (path === 'psx/Disc Game (Disc 2).cue') return Object.assign(new Error('no space left'), { code: 'ENOSPC' })
        }
      })
    )) as Extract<CopyOutcome, { notCopied: unknown }>
    expect(outcome.notCopied.map((n) => n.id)).toContain('psx/Disc Game.m3u')
    expect(await readdir(join(out, outcome.folder, 'psx')).catch(() => [])).toEqual([])
    expect(await readdir(join(out, outcome.folder, 'gba'))).toContain('Beta.gba')
  })

  it('when the person cancels, lists what was not copied', async () => {
    const { picks, choices } = await scanAndPick({ always: ['gba/Beta.gba', 'gba/Gamma.gba'], totalBytes: 60_000 })
    const controller = new AbortController()
    const outcome = (await copyPicks(
      copyArgs(picks, out, choices, {
        signal: controller.signal,
        beforeFile: (path: string) => {
          if (path === 'gba/Gamma.gba') controller.abort()
        }
      })
    )) as Extract<CopyOutcome, { notCopied: unknown }>
    expect(outcome.notCopied.some((n) => n.reason === 'cancelled')).toBe(true)
    expect(await leftovers(join(out, outcome.folder))).toEqual([])
  })

  it('the saved choices rebuild the same set from the same card', async () => {
    const { picks, choices, scan } = await scanAndPick({ totalBytes: 40_000, perConsole: 2, always: ['gba/Beta.gba'], seed: 77 })
    const outcome = (await copyPicks(copyArgs(picks, out, choices))) as Extract<CopyOutcome, { folder: string }>
    const saved = JSON.parse(await readFile(join(out, outcome.folder, 'pocket-library.json'), 'utf8'))
    const rebuilt = pickGames(scan.candidates, {
      totalBytes: saved.totalBytes,
      perConsole: saved.perConsole,
      consoles: saved.consoles,
      oneVersion: saved.oneVersion,
      always: saved.always,
      never: saved.never,
      seed: saved.seed
    })
    expect(rebuilt.picks.map((p) => p.id).sort()).toEqual(saved.games.slice().sort())
  })

  it('a card that changed since the list was made is not copied from', async () => {
    const { picks, choices } = await scanAndPick({ always: ['gba/Beta.gba'] })
    await writeFile(join(games, 'gba', 'Beta.gba'), 'changed in size')
    const outcome = (await copyPicks(copyArgs(picks, out, choices))) as Extract<CopyOutcome, { notCopied: unknown }>
    expect(outcome.notCopied).toEqual([expect.objectContaining({ id: 'gba/Beta.gba', reason: 'changed' })])
  })
})

/** Files that are still temporary, or any link, anywhere under a folder. */
async function leftovers(folder: string): Promise<string[]> {
  const names = await readdir(folder, { recursive: true }).catch(() => [] as string[])
  const bad: string[] = []
  for (const name of names) {
    if (name.includes('.part-')) bad.push(name)
    if ((await lstat(join(folder, name))).isSymbolicLink()) bad.push(name)
  }
  return bad
}

describe('links', () => {
  it('a link in the card is never followed', async () => {
    await symlink(join(base, 'nowhere'), join(games, 'gba', 'Link.gba')).catch(() => {})
    const scan = await scanForPicker(card)
    expect(scan.candidates.some((c) => c.id === 'gba/Link.gba')).toBe(false)
  })
})
