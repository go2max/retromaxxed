import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { destinationProblem } from '../src/core/deleted-scan'
import type { ToolContext } from '../src/core/tool-types'
import { tool } from '../src/main/tools/deleted-recovery'
import { buildVolume, type Built } from './exfat-image'

// The computer's own drive list isn't what is tested here, and reading it can take over 20 seconds on a busy Windows
// computer (the tool then refuses, as it should: tested below).
const drives = vi.hoisted(() => ({ fails: false }))
vi.mock('../src/core/drives', async (original) => ({
  ...(await original<typeof import('../src/core/drives')>()),
  listDrives: async () => {
    if (drives.fails) throw new Error('timed out')
    return []
  }
}))

const dir = mkdtempSync(join(tmpdir(), 'deleted-tool-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')

/** Marks an exFAT file deleted and clears its FAT chain, as a card that lost the list of pieces would show. */
function deleteWithChainCleared(built: Built, path: string): void {
  const p = built.entryOf(path)
  built.bytes[p] = 0x05
  built.bytes[p + 32] = 0x40
  for (let k = 2; k < (built.bytes[p + 1] ?? 0) + 1; k++) built.bytes[p + k * 32] = 0x41
  const dv = new DataView(built.bytes.buffer, built.bytes.byteOffset, built.bytes.byteLength)
  for (const c of built.clustersOf(path)) {
    const at = built.bitmapOffset + ((c - 2) >> 3)
    built.bytes[at] = (built.bytes[at] ?? 0) & ~(1 << ((c - 2) & 7))
    dv.setUint32(built.fatOffset + c * 4, 0, true)
  }
}

/** A copy with one deleted save and one live file, as a plain image file (no partition table). */
function makeCopy(name: string): { image: string; bytes: Uint8Array } {
  const folder = join(dir, name)
  mkdirSync(folder)
  const built = buildVolume({ files: [{ path: 'saves/game.srm', bytes: 9000 }, { path: 'live.txt', bytes: 40 }] })
  const p = built.entryOf('saves/game.srm')
  built.bytes[p] = 0x05
  built.bytes[p + 32] = 0x40
  for (let k = 2; k < (built.bytes[p + 1] ?? 0) + 1; k++) built.bytes[p + k * 32] = 0x41
  for (const c of built.clustersOf('saves/game.srm')) {
    const at = built.bitmapOffset + ((c - 2) >> 3)
    built.bytes[at] = (built.bytes[at] ?? 0) & ~(1 << ((c - 2) & 7))
  }
  const image = join(folder, 'card.img')
  writeFileSync(image, built.bytes)
  return { image, bytes: built.bytes }
}

/** A context with only the parts the tool uses: the picks are given by the test. */
function contextWith(picks: { open?: string[]; folder?: string[] }): ToolContext {
  return {
    askOpen: async (_extensions: string[], options?: { folder?: boolean }) => (options?.folder ? (picks.folder ?? []) : (picks.open ?? [])),
    signal: new AbortController().signal
  } as unknown as ToolContext
}

type Action = (context: ToolContext, args: unknown) => Promise<unknown>
const act = (name: string): Action => tool.actions[name] as Action

describe('the deleted-files tool (main process)', () => {
  it('a copy is looked at, and the reply carries no computer path', async () => {
    const { image } = makeCopy('look')
    const reply = (await act('lookAtCopy')(contextWith({ open: [image] }), undefined)) as { status: string; scanId: string; partitions: { found: { key: string; name: string; rating: string }[] }[] }
    expect(reply.status).toBe('scanned')
    expect(JSON.stringify(reply)).not.toContain(dir)
    expect(JSON.stringify(reply)).not.toContain('card.img')
    const found = reply.partitions.flatMap((p) => p.found)
    expect(found.map((f) => f.name)).toEqual(['game.srm'])
    expect(found[0]?.rating).toBe('likely-complete')
  })

  it('no file chosen gives a plain result and reads nothing', async () => {
    const reply = await act('lookAtCopy')(contextWith({ open: [] }), undefined)
    expect(reply).toEqual({ status: 'nothing-chosen' })
  })

  it('saving copies the chosen file into a new folder, with a note, and the copy is unchanged', async () => {
    const { image } = makeCopy('save')
    const before = sha(image)
    const look = (await act('lookAtCopy')(contextWith({ open: [image] }), undefined)) as { scanId: string; partitions: { found: { key: string }[] }[] }
    const key = look.partitions[0]?.found[0]?.key as string
    const out = join(dir, 'chosen-save')
    mkdirSync(out)
    const reply = (await act('saveChosen')(contextWith({ folder: [out] }), { scanId: look.scanId, keys: [key] })) as { status: string; copied: number; folderName: string }
    expect(reply.status).toBe('saved')
    expect(reply.copied).toBe(1)
    expect(JSON.stringify(reply)).not.toContain(out)
    const made = readdirSync(out)
    expect(made.length).toBe(1)
    const newFolder = join(out, made[0] as string)
    expect(readdirSync(newFolder).sort()).toEqual(['game.srm', 'ratings.txt'])
    expect(readFileSync(join(newFolder, 'ratings.txt'), 'utf8')).toMatch(/rating: Likely complete/)
    expect(sha(image)).toBe(before)
  })

  it('when the drives of this computer cannot be read, nothing is copied', async () => {
    const { image } = makeCopy('no-drives')
    const look = (await act('lookAtCopy')(contextWith({ open: [image] }), undefined)) as { scanId: string; partitions: { found: { key: string }[] }[] }
    const key = look.partitions[0]?.found[0]?.key as string
    const out = join(dir, 'no-drives-out')
    mkdirSync(out)
    drives.fails = true
    try {
      expect(await act('saveChosen')(contextWith({ folder: [out] }), { scanId: look.scanId, keys: [key] })).toMatchObject({ status: 'refused' })
    } finally {
      drives.fails = false
    }
    expect(readdirSync(out)).toEqual([])
  })

  it('a folder the copy is in is refused, and nothing is written there', async () => {
    const { image } = makeCopy('refuse')
    const look = (await act('lookAtCopy')(contextWith({ open: [image] }), undefined)) as { scanId: string; partitions: { found: { key: string }[] }[] }
    const key = look.partitions[0]?.found[0]?.key as string
    const reply = (await act('saveChosen')(contextWith({ folder: [join(dir, 'refuse')] }), { scanId: look.scanId, keys: [key] })) as { status: string; message: string }
    expect(reply.status).toBe('refused')
    expect(reply.message).toMatch(/folder the copy is in/)
    expect(readdirSync(join(dir, 'refuse')).sort()).toEqual(['card.img'])
  })

  it('bad arguments and an old scan id are refused without a path', async () => {
    const { image } = makeCopy('args')
    const look = (await act('lookAtCopy')(contextWith({ open: [image] }), undefined)) as { scanId: string; partitions: { found: { key: string }[] }[] }
    const key = look.partitions[0]?.found[0]?.key as string
    const out = join(dir, 'args-out')
    mkdirSync(out)
    const ctx = contextWith({ folder: [out] })
    expect(((await act('saveChosen')(ctx, { scanId: 'old', keys: [key] })) as { status: string }).status).toBe('failed')
    expect(((await act('saveChosen')(ctx, { scanId: look.scanId, keys: ['../../etc/passwd'] })) as { status: string }).status).toBe('failed')
    expect(((await act('saveChosen')(ctx, { scanId: look.scanId, keys: [] })) as { status: string }).status).toBe('failed')
    expect(((await act('saveChosen')(ctx, 'nonsense')) as { status: string }).status).toBe('failed')
    expect(readdirSync(out)).toEqual([])
  })

  it('a perhaps-complete file keeps its sentence beside its row in the saved list', async () => {
    const built = buildVolume({ files: [{ path: 'game.srm', bytes: 5000 }] })
    deleteWithChainCleared(built, 'game.srm')
    const image = join(dir, 'cleared-copy', 'card.img')
    mkdirSync(join(dir, 'cleared-copy'))
    writeFileSync(image, built.bytes)
    const look = (await act('lookAtCopy')(contextWith({ open: [image] }), undefined)) as { scanId: string; partitions: { found: { key: string }[] }[] }
    const key = look.partitions[0]?.found[0]?.key as string
    const out = join(dir, 'cleared-out')
    mkdirSync(out)
    const reply = (await act('saveChosen')(contextWith({ folder: [out] }), { scanId: look.scanId, keys: [key] })) as { rows: { rating: string; reason: string }[] }
    expect(reply.rows[0]?.rating).toBe('Perhaps complete')
    expect(reply.rows[0]?.reason).toMatch(/Perhaps complete: only if it was stored in one piece\./)
  })

  it('a second save never replaces the first: it goes to a new folder', async () => {
    const { image } = makeCopy('twice')
    const look = (await act('lookAtCopy')(contextWith({ open: [image] }), undefined)) as { scanId: string; partitions: { found: { key: string }[] }[] }
    const key = look.partitions[0]?.found[0]?.key as string
    const out = join(dir, 'twice-out')
    mkdirSync(out)
    const ctx = contextWith({ folder: [out] })
    await act('saveChosen')(ctx, { scanId: look.scanId, keys: [key] })
    await act('saveChosen')(ctx, { scanId: look.scanId, keys: [key] })
    expect(readdirSync(out).length).toBe(2)
  })
})

describe('destinations', () => {
  it('the copy folder and folders inside it are refused; the folder above and others are allowed', () => {
    const copy = join(dir, 'place', 'card.img')
    expect(destinationProblem(join(dir, 'place'), copy)).not.toBeNull()
    expect(destinationProblem(join(dir, 'place', 'sub'), copy)).not.toBeNull()
    expect(destinationProblem(dir, copy)).toBeNull()
    expect(destinationProblem(join(dir, 'elsewhere'), copy)).toBeNull()
  })
})
