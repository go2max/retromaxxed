import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listChanges, undoChange } from '../src/core/changes'
import { discInfo, scanDiscSets, type DiscSet } from '../src/core/disc-playlists'
import { tool } from '../src/main/tools/disc-playlists'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'

const scan = tool.actions.scan!
const apply = tool.actions.apply!

let root: string
let games: string
let drive: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-discs-'))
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

async function put(rel: string, content = `data:${rel}`): Promise<void> {
  const abs = join(games, ...rel.split('/'))
  await mkdir(join(abs, '..'), { recursive: true })
  await writeFile(abs, content)
}

const sha = (text: string | Buffer) => createHash('sha256').update(text).digest('hex')

async function readAll(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const name of (await readdir(dir)).sort()) out[name] = await readFile(join(dir, name), 'utf8')
  return out
}

function ctx(): ToolContext & { record: ReturnType<typeof vi.fn> } {
  const controller = new AbortController()
  return {
    drive,
    vault: root,
    signal: controller.signal,
    progress: () => {},
    change: async (task) => task(),
    record: vi.fn(async () => {}),
    askSave: async () => null,
    askOpen: async () => []
  } as ToolContext & { record: ReturnType<typeof vi.fn> }
}

const playable = (sets: DiscSet[]) => sets.filter((s) => s.state === 'ready')

describe('discInfo', () => {
  it('reads the disc number and the name without the tag', () => {
    expect(discInfo('Final Fantasy VII (USA) (Disc 2).cue')).toEqual({ number: 2, base: 'Final Fantasy VII (USA)' })
    expect(discInfo('Game [Disk 3].chd')).toEqual({ number: 3, base: 'Game' })
    expect(discInfo('Game (CD 1) (Europe).gdi')).toEqual({ number: 1, base: 'Game (Europe)' })
    expect(discInfo('Game (USA).cue')).toEqual({ number: null, base: 'Game (USA)' })
  })
})

describe('scanDiscSets', () => {
  it('does not offer to join zipped discs, and says to extract them', async () => {
    await put('psx/Glass (Disc 1).zip')
    await put('psx/Glass (Disc 2).zip')
    const { sets } = await scanDiscSets(drive)
    expect(sets.map((s) => [s.state, s.content])).toEqual([['check', null]])
    expect(sets[0]!.note).toContain('extract them first')
  })

  it('groups a two-disc PS1 cue set and lists the cue sheets, not the track files', async () => {
    await put('psx/Glass (Disc 1).cue', 'FILE "Glass (Disc 1) (Track 1).bin" BINARY\nTRACK 01 MODE2/2352\n')
    await put('psx/Glass (Disc 1) (Track 1).bin', 'track one')
    await put('psx/Glass (Disc 2).cue', 'FILE "Glass (Disc 2) (Track 1).bin" BINARY\n')
    await put('psx/Glass (Disc 2) (Track 1).bin', 'track two')

    const scan = await scanDiscSets(drive)
    const sets = playable(scan.sets)
    expect(sets).toHaveLength(1)
    expect(sets[0]!.playlist).toBe('Glass.m3u')
    expect(sets[0]!.dir).toBe('')
    expect(sets[0]!.discs).toEqual(['Glass (Disc 1).cue', 'Glass (Disc 2).cue'])
    expect(sets[0]!.content).toBe('Glass (Disc 1).cue\nGlass (Disc 2).cue\n')
  })

  it('keeps region and version tags, so different regions are never joined', async () => {
    await put('psx/Tekken (USA) (Disc 1).chd')
    await put('psx/Tekken (Europe) (Disc 2).chd')
    expect(playable((await scanDiscSets(drive)).sets)).toEqual([])
  })

  it('flags a gap in the disc numbers and makes no playlist', async () => {
    await put('psx/Gap (Disc 1).chd')
    await put('psx/Gap (Disc 3).chd')
    const scan = await scanDiscSets(drive)
    expect(playable(scan.sets)).toEqual([])
    const flagged = scan.sets.find((s) => s.state === 'check')!
    expect(flagged.note).toContain('Disc 2 is missing')
  })

  it('flags a set whose discs are different kinds of file', async () => {
    await put('psx/Mixed (Disc 1).cue')
    await put('psx/Mixed (Disc 2).chd')
    const set = (await scanDiscSets(drive)).sets[0]!
    expect(set.state).toBe('check')
    expect(set.note).toContain('different kinds of file')
  })

  it('flags two sets of the same game in different folders', async () => {
    await put('psx/Copy A/Twin (Disc 1).chd')
    await put('psx/Copy A/Twin (Disc 2).chd')
    await put('psx/Copy B/Twin (Disc 1).chd')
    await put('psx/Copy B/Twin (Disc 2).chd')
    const sets = (await scanDiscSets(drive)).sets
    expect(sets.length).toBe(2)
    expect(sets.every((s) => s.state === 'check')).toBe(true)
  })

  it('flags two files with the same disc number', async () => {
    await put('psx/Twice (Disc 1).chd')
    await put('psx/Twice (Disc 01).chd')
    await put('psx/Twice (Disc 2).chd')
    const sets = (await scanDiscSets(drive)).sets
    expect(playable(sets)).toEqual([])
    expect(sets.some((s) => s.note.includes('Two files are disc 1'))).toBe(true)
  })

  it('does not offer consoles whose folder does not accept playlists', async () => {
    await put('gba/Pair (Disc 1).gba')
    await put('gba/Pair (Disc 2).gba')
    expect((await scanDiscSets(drive)).sets).toEqual([])
  })

  it('does not join a single disc', async () => {
    await put('psx/Solo (Disc 1).chd')
    expect((await scanDiscSets(drive)).sets).toEqual([])
  })

  it('lists saves that follow a disc name', async () => {
    await put('dreamcast/Shenmue (Disc 1).chd')
    await put('dreamcast/Shenmue (Disc 2).chd')
    await put('dreamcast/Shenmue (Disc 1).srm', 'save')
    const set = playable((await scanDiscSets(drive)).sets)[0]!
    expect(set.saves).toEqual(['Shenmue (Disc 1).srm'])
  })

  it('shows an existing correct playlist as done and never changes it', async () => {
    await put('psx/Done (Disc 1).chd')
    await put('psx/Done (Disc 2).chd')
    await put('psx/Done.m3u', 'Done (Disc 1).chd\r\nDone (Disc 2).chd\r\n')
    const set = (await scanDiscSets(drive)).sets[0]!
    expect(set.state).toBe('already')
    expect(set.content).toBeNull()
  })

  it('says when an existing playlist names a missing file', async () => {
    await put('psx/Miss (Disc 1).chd')
    await put('psx/Miss (Disc 2).chd')
    await put('psx/Miss.m3u', 'Miss (Disc 1).chd\nMiss (Disc 9).chd\n')
    const set = (await scanDiscSets(drive)).sets[0]!
    expect(set.state).toBe('missing')
    expect(set.note).toContain('Miss (Disc 9).chd')
  })

  it('leaves a different existing playlist alone', async () => {
    await put('psx/Other (Disc 1).chd')
    await put('psx/Other (Disc 2).chd')
    await put('psx/Other.m3u', 'Other (Disc 2).chd\nOther (Disc 1).chd\n')
    const set = (await scanDiscSets(drive)).sets[0]!
    expect(set.state).toBe('other-exists')
    expect(set.content).toBeNull()
  })

  it('does not crash on a damaged cue sheet', async () => {
    await put('psx/Broken (Disc 1).cue', Buffer.from([0xff, 0x00, 0xfe, 0x13]).toString('latin1'))
    await put('psx/Broken (Disc 2).cue', 'FILE')
    const sets = (await scanDiscSets(drive)).sets
    expect(playable(sets)).toHaveLength(1)
  })

  it('refuses a drive that fails the safety check', async () => {
    await put('psx/Safe (Disc 1).chd')
    await put('psx/Safe (Disc 2).chd')
    expect(await scanDiscSets({ ...drive, system: true })).toEqual({ sets: [], notes: [] })
  })

  it('handles a large library without tests on timing', async () => {
    for (let i = 0; i < 300; i += 1) await put(`psx/Plain ${i}.chd`)
    expect((await scanDiscSets(drive)).sets).toEqual([])
  })
})

describe('the disc playlists tool', () => {
  it('writes the playlist, does not touch the discs, refuses a second run, and undo gives back the same files', async () => {
    await put('psx/Glass (Disc 1).chd', 'disc one bytes')
    await put('psx/Glass (Disc 2).chd', 'disc two bytes')
    const before = await readAll(join(games, 'psx'))

    const context = ctx()
    const scanned = (await scan(context, undefined)) as { sets: { id: string; state: string }[] }
    const id = scanned.sets.find((s) => s.state === 'ready')!.id
    const result = (await apply(context, { ids: [id] })) as { made: string[]; skipped: string[] }
    expect(result.made).toEqual(['Glass.m3u'])
    expect(context.record).toHaveBeenCalledTimes(1)

    const after = await readAll(join(games, 'psx'))
    expect(after['Glass.m3u']).toBe('Glass (Disc 1).chd\nGlass (Disc 2).chd\n')
    for (const name of Object.keys(before)) expect(sha(after[name]!)).toBe(sha(before[name]!))

    // A second look shows it as done, and asking to make it again writes nothing new.
    const again = (await scan(context, undefined)) as { sets: { state: string }[] }
    expect(again.sets.map((s) => s.state)).toEqual(['already'])
    await expect(apply(context, { ids: ['s1'] })).resolves.toMatchObject({ made: [] })

    // Undo removes the playlist and leaves the discs exactly as they were.
    const changes = await listChanges(drive)
    const undone = await undoChange(drive, changes[0]!.id)
    expect(undone.status).toBe('done')
    expect(await readAll(join(games, 'psx'))).toEqual(before)
  })

  it('does not write when the card changed after the preview', async () => {
    await put('psx/Late (Disc 1).chd')
    await put('psx/Late (Disc 2).chd')
    const context = ctx()
    await scan(context, undefined)
    await put('psx/Late (Disc 3).chd')
    const result = (await apply(context, { ids: ['s1'] })) as { made: string[]; skipped: string[] }
    expect(result.made).toEqual([])
    expect(result.skipped.join(' ')).toContain('changed after the preview')
    expect((await readdir(join(games, 'psx'))).includes('Late.m3u')).toBe(false)
  })

  it('rejects choices that are not ids from the last scan', async () => {
    await expect(apply(ctx(), { ids: ['../../etc'] })).rejects.toThrow('Bad request')
    await expect(apply(ctx(), { ids: ['s99'] })).rejects.toThrow()
  })
})

/** Every file in a folder as raw bytes, so undo is checked byte for byte. */
async function bytesOf(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const name of (await readdir(dir)).sort()) out[name] = sha(await readFile(join(dir, name)))
  return out
}

const GAMELIST_CRLF =
  '<?xml version="1.0"?>\r\n<gameList>\r\n\t<!-- keep me -->\r\n' +
  '\t<game>\r\n\t\t<path>./Glass (Disc 1).chd</path>\r\n\t\t<name>Glass</name>\r\n\t</game>\r\n' +
  '\t<game>\r\n\t\t<path>./Glass (Disc 2).chd</path>\r\n\t\t<name>Glass</name>\r\n\t</game>\r\n' +
  '\t<game>\r\n\t\t<path>./Other (USA).chd</path>\r\n\t\t<name>Other</name>\r\n\t</game>\r\n</gameList>\r\n'

describe('hiding single-disc entries with the playlist', () => {
  it('hides both disc entries, keeps every other byte, and one undo gives back the same files', async () => {
    await put('psx/Glass (Disc 1).chd', 'one')
    await put('psx/Glass (Disc 2).chd', 'two')
    await put('psx/gamelist.xml', GAMELIST_CRLF)
    const before = await bytesOf(join(games, 'psx'))

    const context = ctx()
    await scan(context, undefined)
    const result = (await apply(context, { ids: ['s1'], hide: true })) as { made: string[]; hidden: string[] }
    expect(result.made).toEqual(['Glass.m3u'])
    expect(result.hidden.sort()).toEqual(['Glass (Disc 1).chd', 'Glass (Disc 2).chd'])
    expect(context.record).toHaveBeenCalledTimes(1)

    const list = await readFile(join(games, 'psx', 'gamelist.xml'), 'utf8')
    expect(list.match(/<hidden>true<\/hidden>/g)).toHaveLength(2)
    expect(list).not.toContain('<hidden>true</hidden>\r\n\t\t<name>Other')
    // Taking the new tags out gives back the original text exactly.
    expect(list.replace(/\r\n\t\t<hidden>true<\/hidden>/g, '')).toBe(GAMELIST_CRLF)

    const changes = await listChanges(drive)
    expect(changes).toHaveLength(1)
    expect(await undoChange(drive, changes[0]!.id)).toMatchObject({ status: 'done' })
    expect(await bytesOf(join(games, 'psx'))).toEqual(before)
  })

  it('makes the playlist and leaves gamelist.xml alone when hiding is turned off', async () => {
    await put('psx/Glass (Disc 1).chd')
    await put('psx/Glass (Disc 2).chd')
    await put('psx/gamelist.xml', GAMELIST_CRLF)
    const context = ctx()
    await scan(context, undefined)
    await apply(context, { ids: ['s1'], hide: false })
    expect(await readFile(join(games, 'psx', 'gamelist.xml'), 'utf8')).toBe(GAMELIST_CRLF)
  })

  it('says a disc with no entry will still show, and adds no entry for it', async () => {
    await put('psx/Glass (Disc 1).chd')
    await put('psx/Glass (Disc 2).chd')
    await put('psx/gamelist.xml', GAMELIST_CRLF.replace(/<game>\r\n\t\t<path>\.\/Glass \(Disc 2\)[\s\S]*?<\/game>\r\n/, ''))
    const scanned = (await scan(ctx(), undefined)) as { sets: { id: string; hideNote: string }[] }
    expect(scanned.sets[0]!.hideNote).toContain('Glass (Disc 2).chd has no entry in gamelist.xml')
    expect(scanned.sets[0]!.hideNote).toContain('Hides 1 single-disc entry')
  })

  it('reports an unreadable gamelist.xml as unreadable, not as missing or fine, and still makes the playlist', async () => {
    await put('psx/Glass (Disc 1).chd')
    await put('psx/Glass (Disc 2).chd')
    await writeFile(join(games, 'psx', 'gamelist.xml'), Buffer.from([0x3c, 0x67, 0xff, 0xfe, 0x3e]))
    const before = await bytesOf(join(games, 'psx'))
    const context = ctx()
    const scanned = (await scan(context, undefined)) as { sets: { id: string; hideNote: string }[] }
    expect(scanned.sets[0]!.hideNote).toContain("couldn't be read")
    expect(scanned.sets[0]!.hideNote).not.toContain('no entry')
    const result = (await apply(context, { ids: ['s1'], hide: true })) as { made: string[]; hidden: string[] }
    expect(result.made).toEqual(['Glass.m3u'])
    expect(result.hidden).toEqual([])
    expect(await bytesOf(join(games, 'psx'))).toEqual({ ...before, 'Glass.m3u': sha('Glass (Disc 1).chd\nGlass (Disc 2).chd\n') })
  })

  it('says there is no gamelist.xml when the console has none', async () => {
    await put('psx/Glass (Disc 1).chd')
    await put('psx/Glass (Disc 2).chd')
    const scanned = (await scan(ctx(), undefined)) as { sets: { hideNote: string }[] }
    expect(scanned.sets[0]!.hideNote).toBe('There is no gamelist.xml here, so the discs will still show in the menu.')
  })

  it('says discs already hidden are left as they are', async () => {
    await put('psx/Glass (Disc 1).chd')
    await put('psx/Glass (Disc 2).chd')
    await put(
      'psx/gamelist.xml',
      '<gameList>\n<game><path>./Glass (Disc 1).chd</path><hidden>true</hidden></game>\n<game><path>./Glass (Disc 2).chd</path><hidden>true</hidden></game>\n</gameList>\n'
    )
    const scanned = (await scan(ctx(), undefined)) as { sets: { hideNote: string }[] }
    expect(scanned.sets[0]!.hideNote).toBe('The discs are already hidden in the menu.')
  })
})
