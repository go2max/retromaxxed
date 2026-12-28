import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listChanges, undoChange } from '../src/core/changes'
import { PatchError } from '../src/core/patch'
import { copyStem, planCardCopy, preparePatch } from '../src/core/patches'
import type { Drive } from '../src/core/types'
import { tool } from '../src/main/tools/patches'
import type { ToolContext } from '../src/core/tool-types'

/*
 * Made-up games and patches only. The card is a folder on this computer, shaped like a games partition.
 * Every case that matters checks the card before and after, so a write that should not happen is caught.
 */

const GAME = Buffer.from('Hello, world!', 'latin1')
const TARGET = Buffer.from('Hello, brave world!!', 'latin1')

let base: string
let root: string
let drive: Drive
let ledger: { action: string; title: string; result: string }[]
let patchPath: string

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'studio-patches-'))
  root = join(base, 'EASYROMS')
  await mkdir(join(root, 'gba'), { recursive: true })
  await writeFile(join(root, 'gba', 'Game.gba'), GAME)
  drive = {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: root }]
  }
  ledger = []
  patchPath = join(base, 'hack.bps')
  await writeFile(patchPath, bpsPatch(GAME, TARGET))
})

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

function varint(value: number): number[] {
  const out: number[] = []
  let x = value
  for (;;) {
    const low = x % 128
    x = Math.floor(x / 128)
    if (x === 0) return [...out, 0x80 | low]
    out.push(low)
    x -= 1
  }
}

/** A BPS patch from GAME to TARGET, with correct checksums. */
function bpsPatch(source: Buffer, target: Buffer): Buffer {
  const actions = [
    ...varint((7 - 1) * 4 + 0),
    ...varint((6 - 1) * 4 + 1),
    ...Buffer.from('brave ', 'latin1'),
    ...varint((5 - 1) * 4 + 2),
    ...varint(14),
    ...varint((1 - 1) * 4 + 1),
    ...Buffer.from('!', 'latin1'),
    ...varint((1 - 1) * 4 + 3),
    ...varint(36)
  ]
  return withFooter([...Buffer.from('BPS1', 'latin1'), ...varint(source.length), ...varint(target.length), ...varint(0), ...actions], source, target)
}

/** Adds the three checksums that end every BPS patch. */
function withFooter(head: number[], source: Buffer, target: Buffer): Buffer {
  const u32 = (v: number) => {
    const b = Buffer.alloc(4)
    b.writeUInt32LE(v >>> 0)
    return [...b]
  }
  const headBuf = Buffer.from([...head, ...u32(crc32(source)), ...u32(crc32(target))])
  const out = Buffer.alloc(headBuf.length + 4)
  headBuf.copy(out)
  out.writeUInt32LE(crc32(headBuf) >>> 0, headBuf.length)
  return out
}

/** A BPS header that claims a result of `targetSize` bytes, with no actions. The footer is correct. */
function bpsClaiming(targetSize: number): Buffer {
  return withFooter([...Buffer.from('BPS1', 'latin1'), ...varint(GAME.length), ...varint(targetSize), ...varint(0)], GAME, TARGET)
}

function ipsPatch(): Buffer {
  // One record: write "XY" at offset 7 of the game. Then EOF.
  return Buffer.from([...Buffer.from('PATCH', 'latin1'), 0, 0, 7, 0, 2, 0x58, 0x59, ...Buffer.from('EOF', 'latin1')])
}

function contextFor(asks: string[] = [patchPath], signal = new AbortController().signal): ToolContext {
  const queue = [...asks]
  return {
    drive,
    vault: base,
    signal,
    progress: () => {},
    change: async (task) => task(),
    record: async (entry) => {
      ledger.push({ action: entry.action, title: entry.title, result: entry.result })
    },
    askSave: async () => null,
    askOpen: async () => (queue.length > 0 ? [queue.shift()!] : [])
  }
}

function sha(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Every game-side file and folder under the card as "path size sha", so a card can be compared before and after. */
async function snapshot(folder = root, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of (await readdir(folder, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    // The app's own History folder is not the game side of the card: undo keeps its record, so it is left out here.
    if (prefix === '' && entry.name === '.rk3326-studio') continue
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    const abs = join(folder, entry.name)
    if (entry.isDirectory()) out.push(`${rel}/`, ...(await snapshot(abs, rel)))
    else {
      const bytes = await readFile(abs)
      out.push(`${rel} ${bytes.length} ${sha(bytes)}`)
    }
  }
  return out
}

async function exists(rel: string): Promise<boolean> {
  return readFile(join(root, ...rel.split('/'))).then(
    () => true,
    () => false
  )
}

async function chooseGame(ctx: ToolContext, gameId = 'gba/Game.gba') {
  return (await tool.actions.choose!(ctx, { gameId })) as Record<string, unknown>
}

describe('the games list', () => {
  it('lists the card games by id and changes nothing', async () => {
    const before = await snapshot()
    const listed = (await tool.actions.load!(contextFor(), {})) as { games: { id: string; title: string }[] }
    expect(listed.games.map((g) => g.id)).toEqual(['gba/Game.gba'])
    expect(await snapshot()).toEqual(before)
  })

  it('lists 10,000 games', async () => {
    for (let start = 0; start < 10_000; start += 200) {
      await Promise.all(
        Array.from({ length: 200 }, (_, i) => writeFile(join(root, 'gba', `Many ${start + i}.gba`), 'x'))
      )
    }
    const listed = (await tool.actions.load!(contextFor(), {})) as { games: unknown[] }
    expect(listed.games.length).toBe(10_001)
  }, 120_000)
})

describe('choosing a game and a patch', () => {
  it('checks the pair and returns names and sizes only, with nothing written', async () => {
    const before = await snapshot()
    const chosen = await chooseGame(contextFor())
    expect(typeof chosen.id).toBe('string')
    const preview = chosen.preview as Record<string, unknown>
    expect(preview).toMatchObject({ game: 'Game.gba', patch: 'hack.bps', format: 'BPS', outputSize: TARGET.length, suggestedName: 'Game (patched)', extension: '.gba' })
    expect(JSON.stringify(chosen)).not.toContain(base)
    expect(await snapshot()).toEqual(before)
  })

  it('returns a cancel when the patch file dialog is closed', async () => {
    expect(await chooseGame(contextFor([]))).toEqual({ cancelled: true })
  })

  it('refuses a game id that is not on the card, and a non-string id', async () => {
    expect(await chooseGame(contextFor(), 'gba/Nope.gba')).toMatchObject({ problem: expect.any(String) })
    expect(await tool.actions.choose!(contextFor(), { gameId: 42 })).toMatchObject({ problem: expect.any(String) })
    expect(await tool.actions.choose!(contextFor(), { gameId: '../../etc/passwd' })).toMatchObject({ problem: expect.any(String) })
  })

  it('refuses a patch for another version of the game, with a plain sentence', async () => {
    await writeFile(join(root, 'gba', 'Game.gba'), Buffer.from('Hello, mars!!', 'latin1'))
    const before = await snapshot()
    expect(await chooseGame(contextFor())).toEqual({
      problem: 'This patch is for a different version of this game, so no copy was made.'
    })
    expect(await snapshot()).toEqual(before)
  })

  it('refuses a patch that is cut off in the middle, as damaged', async () => {
    await writeFile(patchPath, bpsPatch(GAME, TARGET).subarray(0, 20))
    expect(await chooseGame(contextFor())).toEqual({ problem: 'This patch file is damaged, so it was not used.' })
  })

  it('refuses a patch that claims a 10 GB result before making anything', async () => {
    await writeFile(patchPath, bpsClaiming(10 * 1024 ** 3))
    expect(await chooseGame(contextFor())).toEqual({
      problem: 'The new file would be bigger than 256 MB, so no copy was made.'
    })
  })

  it('says an IPS patch cannot be checked, before anything is saved', async () => {
    await writeFile(patchPath, ipsPatch())
    const chosen = await chooseGame(contextFor())
    const preview = chosen.preview as { format: string; checkNote: string }
    expect(preview.format).toBe('IPS')
    expect(preview.checkNote.startsWith("This kind of patch can't be checked")).toBe(true)
  })

  it('refuses a zipped game, and says to unpack it first', async () => {
    await writeFile(join(root, 'gba', 'Zipped.gba'), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]))
    const chosen = await chooseGame(contextFor(), 'gba/Zipped.gba')
    expect(String(chosen.problem)).toContain('Unpack it first')
  })

  it('refuses a patch that is itself a zip file', async () => {
    await writeFile(patchPath, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]))
    expect(String(((await chooseGame(contextFor())) as { problem: string }).problem)).toContain('Unzip it first')
  })
})

describe('saving the copy', () => {
  it('writes a new file beside the game under the suggested name, and leaves the game unchanged', async () => {
    const gameBefore = await readFile(join(root, 'gba', 'Game.gba'))
    const chosen = await chooseGame(contextFor())
    const saved = (await tool.actions.save!(contextFor(), { id: chosen.id })) as { saved: string }
    expect(saved).toEqual({ saved: 'Game (patched).gba' })
    expect(await readFile(join(root, 'gba', 'Game (patched).gba'))).toEqual(TARGET)
    expect(await readFile(join(root, 'gba', 'Game.gba'))).toEqual(gameBefore)
    expect(ledger).toEqual([{ action: 'patch', title: 'Made a patched copy: Game (patched).gba', result: 'done' }])
  })

  it('takes the game extension off a typed name, so it is not doubled', async () => {
    const chosen = await chooseGame(contextFor())
    expect(await tool.actions.save!(contextFor(), { id: chosen.id, name: 'My Hack.gba' })).toEqual({ saved: 'My Hack.gba' })
    expect(await exists('gba/My Hack.gba')).toBe(true)
    expect(await exists('gba/My Hack.gba.gba')).toBe(false)
  })

  it('undo removes exactly that copy, and the card is identical to before', async () => {
    const before = await snapshot()
    const chosen = await chooseGame(contextFor())
    await tool.actions.save!(contextFor(), { id: chosen.id })
    expect(await snapshot()).not.toEqual(before)
    const [change] = await listChanges(drive)
    expect(change).toBeDefined()
    expect(await undoChange(drive, change!.id)).toMatchObject({ status: 'done' })
    expect(await snapshot()).toEqual(before)
  })

  it('refuses a name that exists, in any letter case, and writes nothing', async () => {
    await writeFile(join(root, 'gba', 'Game (patched).gba'), 'someone else')
    const before = await snapshot()
    const chosen = await chooseGame(contextFor())
    const result = (await tool.actions.save!(contextFor(), { id: chosen.id })) as { problem: string }
    expect(result.problem).toContain('already on the card')
    expect(await snapshot()).toEqual(before)
    const other = await chooseGame(contextFor())
    expect(await tool.actions.save!(contextFor(), { id: other.id, name: 'GAME (PATCHED)' })).toMatchObject({ problem: expect.any(String) })
    expect(await snapshot()).toEqual(before)
  })

  it.each([
    ['..'],
    ['a/b'],
    ['a\\b'],
    ['CON'],
    ['bad:name'],
    ['  '],
    ['.hidden'],
    ['trailing.']
  ])('refuses the name %j with the name rules, and writes nothing', async (name) => {
    const before = await snapshot()
    const chosen = await chooseGame(contextFor())
    expect(await tool.actions.save!(contextFor(), { id: chosen.id, name })).toMatchObject({ problem: expect.any(String) })
    expect(await snapshot()).toEqual(before)
  })

  it('refuses an id that was not checked first, or was already used', async () => {
    expect(await tool.actions.save!(contextFor(), { id: 'nope' })).toMatchObject({ problem: expect.any(String) })
    const chosen = await chooseGame(contextFor())
    await tool.actions.save!(contextFor(), { id: chosen.id })
    expect(await tool.actions.save!(contextFor(), { id: chosen.id, name: 'Again' })).toMatchObject({ problem: expect.any(String) })
  })

  it('refuses when the game changed after it was checked, and writes nothing', async () => {
    const chosen = await chooseGame(contextFor())
    await writeFile(join(root, 'gba', 'Game.gba'), Buffer.from('Hello, mars!!', 'latin1'))
    const before = await snapshot()
    expect(await tool.actions.save!(contextFor(), { id: chosen.id })).toMatchObject({ problem: expect.any(String) })
    expect(await snapshot()).toEqual(before)
  })

  it('does nothing when cancelled before the write, and writes nothing', async () => {
    const chosen = await chooseGame(contextFor())
    const controller = new AbortController()
    controller.abort()
    const before = await snapshot()
    expect(await tool.actions.save!(contextFor([], controller.signal), { id: chosen.id })).toEqual({ cancelled: true })
    expect(await snapshot()).toEqual(before)
  })

  it('refuses the copy when the card has too little free space, and writes nothing', async () => {
    const prepared = await preparePatch(join(root, 'gba', 'Game.gba'), patchPath)
    const before = await snapshot()
    await expect(planCardCopy(drive, prepared, 'gba/Game.gba', 'Game (patched)', { freeBytes: async () => 1024 })).rejects.toThrow(
      /needs .* free on the card/
    )
    await expect(planCardCopy(drive, prepared, 'gba/Game.gba', 'Game (patched)', { freeBytes: async () => null })).rejects.toBeInstanceOf(PatchError)
    expect(await snapshot()).toEqual(before)
  })
})

describe('the pieces', () => {
  it('suggests "<game name> (patched)" and takes the extension from the game', () => {
    expect(copyStem('Game.gba', undefined, 'Game (patched)')).toEqual({ ok: true, stem: 'Game (patched)' })
    expect(copyStem('Game.gba', 'Game.gba', 'x')).toEqual({ ok: true, stem: 'Game' })
    expect(copyStem('Game.gba', 7, 'x')).toMatchObject({ ok: false })
  })

  it('reports the checksum of the result, and refuses a result that does not match', async () => {
    // Flip one bit of the target checksum, then make the patch's own checksum correct again.
    const bad = bpsPatch(GAME, TARGET)
    bad[bad.length - 8] = bad[bad.length - 8]! ^ 1
    bad.writeUInt32LE(crc32(bad.subarray(0, bad.length - 4)) >>> 0, bad.length - 4)
    await writeFile(patchPath, bad)
    expect(await chooseGame(contextFor())).toEqual({ problem: 'The new file did not match its checksum, so no copy was made.' })
  })
})
