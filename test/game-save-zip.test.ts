import { createReadStream, createWriteStream } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as yazl from 'yazl'
import { consoleInfo } from '../src/core/consoles'
import {
  applyZipsToPlan,
  checkZipAgainst,
  makeCheckedZip,
  percentSaved,
  sameBytes,
  zipNameFor,
  zipOffered,
  type MadeZip
} from '../src/core/game-save-zip'
import type { ImportItem, ImportPlan } from '../src/core/game-import'

/*
 * "Save room: store as .zip" (issue #357, part 1). Real files are written in a temporary folder, zipped, unpacked
 * again and compared. Names are ones Windows allows, and every card path uses "/".
 */

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-save-zip-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** A cartridge-like file that compresses well: a repeated header and a short pattern. */
function compressible(size: number): Buffer {
  const out = Buffer.alloc(size)
  for (let i = 0; i < size; i++) out[i] = (i % 97) & 0x3f
  return out
}

/** Bytes that do not compress, from a fixed seed so the test is the same every run. */
function noisy(size: number): Buffer {
  const out = Buffer.alloc(size)
  let x = 0x9e3779b9
  for (let i = 0; i < size; i++) {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    out[i] = x & 0xff
  }
  return out
}

async function writeIn(name: string, data: Buffer): Promise<string> {
  const abs = join(root, name)
  await writeFile(abs, data)
  return abs
}

async function zipOf(entries: { name: string; data: Buffer }[], name: string): Promise<string> {
  const zip = new yazl.ZipFile()
  for (const e of entries) zip.addBuffer(e.data, e.name, { compress: true })
  zip.end()
  const abs = join(root, name)
  await pipeline(zip.outputStream, createWriteStream(abs, { flags: 'wx' }))
  return abs
}

async function bytesOf(abs: string): Promise<Buffer> {
  return readFile(abs)
}

describe('zip names and which games are offered', () => {
  it('replaces the game ending with .zip and keeps the stem', () => {
    expect(zipNameFor('Game (USA).gba')).toBe('Game (USA).zip')
    expect(zipNameFor('Game.Name.gb')).toBe('Game.Name.zip')
    expect(zipNameFor('NoEnding')).toBe('NoEnding.zip')
  })

  it('offers cartridge games in consoles whose own list accepts .zip', () => {
    expect(zipOffered('gba', 'Pokemon.gba')).toBe(true)
    expect(zipOffered('snes', 'Game.sfc')).toBe(true)
    expect(zipOffered('megadrive', 'Game.md')).toBe(true)
    expect(zipOffered('n64', 'Game.z64')).toBe(true)
  })

  it('never offers discs, PSP, arcade, program folders, .bin or games whose console does not accept .zip', () => {
    expect(zipOffered('psx', 'Game.cue')).toBe(false)
    expect(zipOffered('psp', 'Game.iso')).toBe(false)
    expect(zipOffered('psp', 'Game.cso')).toBe(false)
    expect(zipOffered('megadrive', 'Game.bin')).toBe(false)
    expect(zipOffered('gba', 'Game.zip')).toBe(false)
    expect(zipOffered('gba', 'Game.nes')).toBe(false)
    expect(zipOffered('nosuchfolder', 'Game.gba')).toBe(false)
    expect(consoleInfo('arcade')?.arcade).toBe(true)
    expect(zipOffered('arcade', 'Game.zip')).toBe(false)
    const noZip = ['psp', 'psx'].find((f) => !consoleInfo(f)?.extensions.includes('.zip'))
    expect(noZip).toBeDefined()
  })
})

describe('zipping a game and checking it again', () => {
  it('stores a zip that unpacks to the same bytes and is smaller', async () => {
    const data = compressible(200 * 1024)
    const src = await writeIn('Game.gba', data)
    const zipAbs = join(root, 'out.zip')
    const result = await makeCheckedZip(src, 'Game.gba', zipAbs)
    expect('made' in result).toBe(true)
    const made = (result as { made: MadeZip }).made
    expect(made.originalBytes).toBe(data.length)
    expect(made.bytes).toBe((await stat(zipAbs)).size)
    expect(made.bytes).toBeLessThan(data.length * 0.9)
    const again = await checkZipAgainst(zipAbs, src, 'Game.gba', data.length)
    expect(again).toEqual({ ok: true })
    expect(percentSaved(made.originalBytes, made.bytes)).toBeGreaterThan(10)
  })

  it('keeps the original when the zip saves less than 10 %', async () => {
    const data = noisy(64 * 1024)
    const src = await writeIn('Noise.gba', data)
    const zipAbs = join(root, 'noise.zip')
    const result = await makeCheckedZip(src, 'Noise.gba', zipAbs)
    expect('reason' in result).toBe(true)
    expect((result as { reason: string }).reason).toContain('saves too little')
  })

  it('refuses a zip whose inside is one byte different from the original', async () => {
    const data = compressible(50 * 1024)
    const other = Buffer.from(data)
    other[1234] = (other[1234]! + 1) & 0xff
    const src = await writeIn('Game.gba', data)
    const zipAbs = await zipOf([{ name: 'Game.gba', data: other }], 'changed.zip')
    const check = await checkZipAgainst(zipAbs, src, 'Game.gba', data.length)
    expect(check.ok).toBe(false)
    if (!check.ok) expect(check.reason).toContain('not the same')
  })

  it('refuses a zip with two files, a zip with another name, and a damaged zip', async () => {
    const data = compressible(4096)
    const src = await writeIn('Game.gba', data)
    const two = await zipOf([{ name: 'Game.gba', data }, { name: 'Other.txt', data: Buffer.from('x') }], 'two.zip')
    expect((await checkZipAgainst(two, src, 'Game.gba', data.length)).ok).toBe(false)
    const renamed = await zipOf([{ name: 'Renamed.gba', data }], 'renamed.zip')
    const r = await checkZipAgainst(renamed, src, 'Game.gba', data.length)
    expect(r.ok).toBe(false)
    const damaged = join(root, 'damaged.zip')
    await writeFile(damaged, noisy(3000))
    expect((await checkZipAgainst(damaged, src, 'Game.gba', data.length)).ok).toBe(false)
  })

  it('compares streams in pieces of different sizes', async () => {
    const a = Buffer.from('abcdefghijklmnop')
    async function* in3(b: Buffer): AsyncGenerator<Uint8Array> {
      yield b.subarray(0, 3)
      yield b.subarray(3, 3)
      yield b.subarray(3, 11)
      yield b.subarray(11)
    }
    async function* in5(b: Buffer): AsyncGenerator<Uint8Array> {
      yield b.subarray(0, 5)
      yield b.subarray(5)
    }
    expect(await sameBytes(in3(a), in5(a))).toBe(true)
    expect(await sameBytes(in3(a), in5(Buffer.from('abcdefghijklmnoq')))).toBe(false)
    expect(await sameBytes(in3(a), in5(a.subarray(0, 15)))).toBe(false)
    expect(await sameBytes(in3(a.subarray(0, 15)), in5(a))).toBe(false)
  })

  it('reads the real file back the same way a copy would', async () => {
    const data = compressible(30 * 1024)
    const src = await writeIn('Read.gba', data)
    const copy = join(root, 'copy.bin')
    await pipeline(createReadStream(src), createWriteStream(copy, { flags: 'wx' }))
    expect(await sameBytes(createReadStream(copy), createReadStream(src))).toBe(true)
    expect((await bytesOf(copy)).equals(data)).toBe(true)
  })
})

function fakeItem(id: number, name: string, folder: string, bytes: number): ImportItem {
  return {
    id,
    name,
    bytes,
    status: 'ready',
    reason: null,
    folder,
    folderFrom: 'one-console',
    group: null,
    rel: `${folder}/${name}`,
    warning: null
  } as unknown as ImportItem
}

function fakePlan(items: ImportItem[]): ImportPlan {
  const readyBytes = items.reduce((s, i) => s + i.bytes, 0)
  return {
    items,
    needChoice: [],
    typeChoices: [],
    invalidAnyway: [],
    readyCount: items.length,
    readyBytes,
    neededBytes: readyBytes + 64 * 1024 * 1024,
    freeBytes: 10 * 1024 * 1024 * 1024,
    blocked: null,
    signature: 'x',
    notes: []
  } as ImportPlan
}

describe('applying zips to a plan', () => {
  it('moves zipped games to .zip names and sizes, and counts the totals again', () => {
    const plan = fakePlan([fakeItem(0, 'A.gba', 'gba', 1000), fakeItem(1, 'B.gba', 'gba', 500)])
    const made = new Map<number, MadeZip>([[0, { abs: '/x/0.zip', bytes: 300, crc32: 1, originalBytes: 1000 }]])
    const out = applyZipsToPlan(plan, made, new Set(), 10 * 1024 * 1024 * 1024)
    expect(out.zipped.has(0)).toBe(true)
    expect(out.plan.items[0]!.rel).toBe('gba/A.zip')
    expect(out.plan.items[0]!.bytes).toBe(300)
    expect(out.plan.items[1]!.rel).toBe('gba/B.gba')
    expect(out.plan.readyBytes).toBe(800)
    expect(out.plan.neededBytes).toBe(800 + 64 * 1024 * 1024)
    expect(out.plan.signature).not.toBe(plan.signature)
  })

  it('keeps the original when its .zip name is already on the card', () => {
    const plan = fakePlan([fakeItem(0, 'A.gba', 'gba', 1000)])
    const made = new Map<number, MadeZip>([[0, { abs: '/x/0.zip', bytes: 300, crc32: 1, originalBytes: 1000 }]])
    const out = applyZipsToPlan(plan, made, new Set(['gba/a.zip']), 10 * 1024 * 1024 * 1024)
    expect(out.zipped.size).toBe(0)
    expect(out.plan.items[0]!.rel).toBe('gba/A.gba')
    expect(out.kept.get(0)).toContain('already on the card')
  })

  it('never gives two ready files the same card name when a picked .zip has the zip name', () => {
    // The person picks A.gba (to be zipped) and A.zip together. Both would land on gba/A.zip.
    const plan = fakePlan([fakeItem(0, 'A.gba', 'gba', 1000), fakeItem(1, 'A.zip', 'gba', 500)])
    const made = new Map<number, MadeZip>([[0, { abs: '/x/0.zip', bytes: 300, crc32: 1, originalBytes: 1000 }]])
    const out = applyZipsToPlan(plan, made, new Set(), 10 * 1024 * 1024 * 1024)
    const readyRels = out.plan.items.filter((i) => i.status === 'ready' && i.rel !== null).map((i) => i.rel!.toLowerCase())
    expect(new Set(readyRels).size).toBe(readyRels.length)
    expect(out.zipped.has(0)).toBe(false)
    expect(out.kept.get(0)).toBeDefined()
  })

  it('blocks the copy when the zipped total still does not fit', () => {
    const plan = fakePlan([fakeItem(0, 'A.gba', 'gba', 1000)])
    const made = new Map<number, MadeZip>([[0, { abs: '/x/0.zip', bytes: 300, crc32: 1, originalBytes: 1000 }]])
    const out = applyZipsToPlan(plan, made, new Set(), 10 * 1024 * 1024)
    expect(out.plan.blocked).toContain('not enough space')
  })
})

describe('measured saving', () => {
  it('reports a whole percent and never more than 100 or less than 0', () => {
    expect(percentSaved(1000, 300)).toBe(70)
    expect(percentSaved(1000, 1200)).toBe(0)
    expect(percentSaved(0, 0)).toBe(0)
  })
})
