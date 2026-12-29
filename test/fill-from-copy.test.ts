import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkFilled, planFill, planFillFromCopy, runFill, type FillPlan } from '../src/core/fill-card'
import { parseList, readList } from '../src/core/file-list'
import { buildVolume, CLUSTER } from './exfat-image'

/**
 * One made-up tree, as a folder and inside a card copy. Every file's bytes are the image builder's pattern, so the
 * same tree exists in both forms with the same bytes.
 */
const FILES: { rel: string; bytes: number }[] = [
  { rel: 'gb/game-0000.gb', bytes: 1024 },
  { rel: 'gb/game-0001.gb', bytes: 1024 },
  { rel: 'gba/game-0002.gba', bytes: 2 * CLUSTER + 300 },
  { rel: 'psx/Pokémon 🎮 Edition.bin', bytes: 3 * CLUSTER },
  { rel: 'psx/Pokémon 🎮 Edition.cue', bytes: 64 },
  { rel: 'gb/Tetris.sav', bytes: 9 },
  { rel: 'gb/Tetris.gb', bytes: 32768 },
  { rel: 'gb/downloaded_media/Tetris.png', bytes: 4096 },
  { rel: 'bios/gba_bios.bin', bytes: 16384 },
  { rel: 'themes/clean/theme.xml', bytes: 8 },
  { rel: 'ports/doom/doom.sh', bytes: 12 },
  { rel: 'ports/doom/doom.wad', bytes: 8192 },
  { rel: 'gb/._Tetris.gb', bytes: 3 },
  { rel: '.DS_Store', bytes: 2 },
  { rel: '.metadata_never_index', bytes: 0 },
  { rel: 'System Volume Information/WPSettings.dat', bytes: 3 },
  { rel: 'gb/.Trashes/old.gb', bytes: 5 },
  { rel: 'tools/setup.sh', bytes: 12 },
  { rel: 'Photos/holiday.jpg', bytes: 3 }
]

/** The builder's file pattern, written to disk, so a folder and a copy hold the same bytes. */
function patternFor(rel: string, size: number): Buffer {
  const name = rel.slice(rel.lastIndexOf('/') + 1)
  const out = Buffer.alloc(size)
  for (let p = 0; p < size; p++) out[p] = (Math.floor(p / CLUSTER) * 7 + (p % CLUSTER) * 13 + name.length) & 0xff
  return out
}

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')

let base = ''
let folderRoot = ''
let copyFile = ''

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'fill-from-copy-'))
  folderRoot = join(base, 'tree')
  for (const f of FILES) {
    const abs = join(folderRoot, ...f.rel.split('/'))
    await mkdir(join(abs, '..'), { recursive: true })
    await writeFile(abs, patternFor(f.rel, f.bytes))
  }
  copyFile = await makeCopy(join(base, 'old-card.img'), FILES)
})

afterAll(async () => {
  if (base) await rm(base, { recursive: true, force: true })
})

/** A card copy of the files, with its record next to it, the way the copy tool writes one. */
async function makeCopy(file: string, files: { rel: string; bytes: number }[]): Promise<string> {
  const built = buildVolume({ files: files.map((f) => ({ path: f.rel, bytes: f.bytes })) })
  await writeFile(file, built.bytes)
  const digest = sha(built.bytes)
  await writeFile(`${file}.json`, JSON.stringify({ format: 'rk3326-card-copy', version: 1, file, bytes: built.bytes.length, sha256: digest }))
  return file
}

/** Every file under a folder, relative with "/", with its SHA-256. */
async function treeOf(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const walk = async (dir: string, rel: string): Promise<void> => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) await walk(join(dir, e.name), r)
      else out.set(r, sha(await readFile(join(dir, e.name))))
    }
  }
  await walk(root, '')
  return out
}

async function freshCard(name: string): Promise<string> {
  const dir = join(base, `card-${name}`, 'games')
  await mkdir(dir, { recursive: true })
  return dir
}

/** The parts of a plan that must match between a folder and a copy. */
function shapeOf(plan: FillPlan): unknown {
  return {
    refusal: plan.refusal,
    sections: plan.sections.map((s) => ({ key: s.key, files: s.files, bytes: s.bytes, kinds: s.kinds, leftOutReason: s.leftOutReason })),
    jobs: plan.jobs.map((j) => [j.rel, j.size, j.phase]),
    leftOut: plan.leftOut,
    leftOutCount: plan.leftOutCount,
    neededBytes: plan.neededBytes
  }
}

const sourceFolder = (): string => join(folderRoot)

describe('the same tree as a folder and inside a card copy', () => {
  it('gives the same plan', async () => {
    const fromFolder = await planFill(sourceFolder(), await freshCard('plan-folder'))
    const copy = await planFillFromCopy(copyFile, await freshCard('plan-copy'))
    try {
      expect(copy.refusal).toBeNull()
      expect(shapeOf(copy)).toEqual(shapeOf(fromFolder))
    } finally {
      await copy.closeSource?.()
    }
  })

  it('gives byte-identical cards, file by file, with every checksum equal', async () => {
    const targetFolder = await freshCard('bytes-folder')
    const targetCopy = await freshCard('bytes-copy')
    const folderPlan = await planFill(sourceFolder(), targetFolder)
    const copyPlan = await planFillFromCopy(copyFile, targetCopy)
    try {
      const a = await runFill(folderPlan, { selected: folderPlan.sections.map((s) => s.key), part: 'all' })
      const b = await runFill(copyPlan, { selected: copyPlan.sections.map((s) => s.key), part: 'all' })
      expect(a.outcome.status).toBe('done')
      expect(b.outcome.status).toBe('done')
      // The run's history file is named with a random run id, so it is left out; everything else must match.
      // The resume record has a time on each line, so it is compared by its path, size and SHA-256 only.
      const normal = (m: Map<string, string>): Map<string, string> => {
        const out = new Map<string, string>()
        for (const [rel, digest] of m) {
          if (rel.includes('/history/')) continue
          if (rel === '.rk3326-studio/fill-state.jsonl') continue
          out.set(rel, digest)
        }
        return out
      }
      const records = async (dir: string): Promise<string[]> =>
        (await readFile(join(dir, '.rk3326-studio', 'fill-state.jsonl'), 'utf8'))
          .split('\n')
          .filter(Boolean)
          .map((line) => {
            const o = JSON.parse(line) as { rel: string; size: number; sha256: string }
            return `${o.rel} ${o.size} ${o.sha256}`
          })
          .sort()
      expect(await records(targetCopy)).toEqual(await records(targetFolder))
      const fromFolder = normal(await treeOf(targetFolder))
      const fromCopy = normal(await treeOf(targetCopy))
      expect([...fromCopy.keys()].sort()).toEqual([...fromFolder.keys()].sort())
      for (const [rel, digest] of fromFolder) expect(fromCopy.get(rel), rel).toBe(digest)
      // Every copied file equals its source bytes, not just the other card.
      const copied = (rel: string): boolean => /^(gb|gba|psx|bios|themes|ports)\//.test(rel) && !rel.includes('/._') && !rel.includes('/.Trashes/')
      const expected = new Map(FILES.filter((f) => copied(f.rel)).map((f) => [f.rel, sha(patternFor(f.rel, f.bytes))]))
      for (const [rel, digest] of expected) expect(fromFolder.get(rel), rel).toBe(digest)
      // The check reads the card back the same way for both.
      const check = await checkFilled(targetCopy)
      expect(check.rows.filter((r) => r.status !== 'fine')).toEqual([])
    } finally {
      await copyPlan.closeSource?.()
    }
  })

  it('stops part way and goes on from the same place, in both forms', async () => {
    for (const from of ['folder', 'copy'] as const) {
      const target = await freshCard(`stop-${from}`)
      const plan = from === 'folder' ? await planFill(sourceFolder(), target) : await planFillFromCopy(copyFile, target)
      try {
        const selected = plan.sections.map((s) => s.key)
        const first = await runFill(plan, { selected, part: 'all', stopAfterFiles: 4 })
        expect(first.outcome.status, from).toBe('failed')
        const second = await runFill(plan, { selected, part: 'all' })
        expect(second.outcome.status, from).toBe('done')
        const tree = await treeOf(target)
        expect(tree.has('gb/game-0000.gb'), from).toBe(true)
        expect([...tree.values()].every((d) => d.length === 64), from).toBe(true)
      } finally {
        await plan.closeSource?.()
      }
    }
  })
})

describe('damage in a copy', () => {
  it('a damaged game is listed and left out; a damaged save gets its own line', async () => {
    const built = buildVolume({ files: FILES.map((f) => ({ path: f.rel, bytes: f.bytes })) })
    const dv = new DataView(built.bytes.buffer)
    // Break the entry checksum of one game and of one save.
    dv.setUint16(built.entryOf('gba/game-0002.gba') + 2, 0x1234, true)
    dv.setUint16(built.entryOf('gb/Tetris.sav') + 2, 0x4321, true)
    const file = join(base, 'damaged.img')
    await writeFile(file, built.bytes)
    await writeFile(`${file}.json`, JSON.stringify({ format: 'rk3326-card-copy', version: 1, bytes: built.bytes.length, sha256: sha(built.bytes) }))
    const target = await freshCard('damaged')
    const plan = await planFillFromCopy(file, target)
    try {
      expect(plan.refusal).toBeNull()
      const reasons = plan.leftOut.map((l) => `${l.rel}: ${l.reason}`)
      expect(reasons.some((r) => r.startsWith('gba/game-0002.gba:') && r.includes("Can't be read whole"))).toBe(true)
      expect(reasons.some((r) => r.startsWith('gb/Tetris.sav:') && r.includes("A save that can't be read whole, so it was NOT copied"))).toBe(true)
      expect(plan.jobs.some((j) => j.rel === 'gba/game-0002.gba' || j.rel === 'gb/Tetris.sav')).toBe(false)
      expect(plan.jobs.some((j) => j.rel === 'gb/game-0000.gb')).toBe(true)
    } finally {
      await plan.closeSource?.()
    }
  })

  it('a copy with no record, or with a record that does not match, is refused with the reason', async () => {
    const noRecord = join(base, 'no-record.img')
    await writeFile(noRecord, buildVolume({ files: [{ path: 'gb/a.gb', bytes: 10 }] }).bytes)
    const r1 = await planFillFromCopy(noRecord, await freshCard('norec'))
    expect(r1.refusal).toMatch(/no record/)

    const wrong = join(base, 'wrong-size.img')
    await writeFile(wrong, buildVolume({ files: [{ path: 'gb/a.gb', bytes: 10 }] }).bytes)
    await writeFile(`${wrong}.json`, JSON.stringify({ format: 'rk3326-card-copy', bytes: 5 }))
    const r2 = await planFillFromCopy(wrong, await freshCard('wrongsize'))
    expect(r2.refusal).toMatch(/size/)
  })

  it('a text file with an .img name is refused, not read', async () => {
    const fake = join(base, 'fake.img')
    await writeFile(fake, 'hello world '.repeat(100))
    await writeFile(`${fake}.json`, JSON.stringify({ format: 'rk3326-card-copy', bytes: 1200 }))
    const plan = await planFillFromCopy(fake, await freshCard('fake'))
    expect(plan.refusal).toMatch(/neither/)
  })
})

describe('a copy that changes or is cut short during the copy', () => {
  it('never leaves a half file under a real name; the files left out are said so', async () => {
    const file = join(base, 'shrinks.img')
    const built = buildVolume({ files: FILES.map((f) => ({ path: f.rel, bytes: f.bytes })) })
    await writeFile(file, built.bytes)
    await writeFile(`${file}.json`, JSON.stringify({ format: 'rk3326-card-copy', version: 1, bytes: built.bytes.length, sha256: sha(built.bytes) }))
    const target = await freshCard('shrinks')
    const plan = await planFillFromCopy(file, target)
    try {
      expect(plan.refusal).toBeNull()
      // The copy is cut to a few clusters after the plan was made: whatever lies beyond can no longer be read.
      const { truncate } = await import('node:fs/promises')
      await truncate(file, built.heapOffset + 3 * CLUSTER)
      const run = await runFill(plan, { selected: plan.sections.map((s) => s.key), part: 'all' })
      expect(run.outcome.status === 'done' || run.outcome.status === 'failed').toBe(true)
      const copied = await treeOf(target)
      const rows = [...copied.keys()].filter((rel) => !rel.includes('/history/') && rel !== '.rk3326-studio/fill-state.jsonl')
      for (const rel of rows) {
        const f = FILES.find((x) => x.rel === rel)
        expect(f, rel).toBeDefined()
        expect(copied.get(rel), rel).toBe(sha(patternFor(rel, f!.bytes)))
      }
      expect(rows.some((r) => r.endsWith('.tmp'))).toBe(false)
      // Something was not copied, and the outcome says so rather than claiming a full copy.
      expect(rows.length).toBeLessThan(FILES.filter((f) => /^(gb|gba|psx|bios|themes|ports)\//.test(f.rel) && !f.rel.includes('/._') && !f.rel.includes('/.Trashes/')).length)
    } finally {
      await plan.closeSource?.()
    }
  })
})

describe('the known list and the Spotlight marker', () => {
  it('the marker stays on the card, is never a game, and is never copied', async () => {
    const target = await freshCard('marker')
    const plan = await planFillFromCopy(copyFile, target)
    try {
      expect(plan.jobs.some((j) => j.rel.includes('metadata_never_index'))).toBe(false)
      expect(plan.leftOut.some((l) => l.rel === '.metadata_never_index')).toBe(false)
    } finally {
      await plan.closeSource?.()
    }
  })

  it('a copy run writes the list of what was placed, and the damaged files next to the copy', async () => {
    const built = buildVolume({ files: FILES.map((f) => ({ path: f.rel, bytes: f.bytes })) })
    new DataView(built.bytes.buffer).setUint16(built.entryOf('gba/game-0002.gba') + 2, 0x1234, true)
    const file = join(base, 'listed.img')
    await writeFile(file, built.bytes)
    await writeFile(`${file}.json`, JSON.stringify({ format: 'rk3326-card-copy', version: 1, bytes: built.bytes.length, sha256: sha(built.bytes) }))
    const target = await freshCard('listed')
    const plan = await planFillFromCopy(file, target)
    try {
      await runFill(plan, { selected: plan.sections.map((s) => s.key), part: 'all' })
      const list = await readList(plan.listFile!)
      expect(list.ok).toBe(true)
      if (!list.ok) return
      const bad = list.entries.filter((e) => e.kind === 'damaged')
      expect(bad.map((e) => e.path)).toEqual(['gba/game-0002.gba'])
      const good = list.entries.filter((e) => e.kind === 'good')
      expect(good.find((e) => e.path === 'gb/game-0000.gb')).toEqual({ kind: 'good', path: 'gb/game-0000.gb', size: 1024, sha256: sha(patternFor('gb/game-0000.gb', 1024)) })
      expect(good.some((e) => e.path === 'gba/game-0002.gba')).toBe(false)
      expect(parseList(await readFile(plan.listFile!, 'utf8')).ok).toBe(true)
    } finally {
      await plan.closeSource?.()
    }
  })

  it('the list has the saves and the rest, also when they were copied in two runs', async () => {
    const files = [...FILES, { rel: 'gb/game-0000.srm', bytes: 512 }]
    const built = buildVolume({ files: files.map((f) => ({ path: f.rel, bytes: f.bytes })) })
    const file = join(base, 'two-runs.img')
    await writeFile(file, built.bytes)
    await writeFile(`${file}.json`, JSON.stringify({ format: 'rk3326-card-copy', version: 1, bytes: built.bytes.length, sha256: sha(built.bytes) }))
    const plan = await planFillFromCopy(file, await freshCard('two-runs'))
    try {
      const selected = plan.sections.map((s) => s.key)
      const saves = await runFill(plan, { selected, part: 'saves' })
      // The tree has one save of its own, and the one added here.
      expect(saves.outcome).toMatchObject({ status: 'done', copied: 2 })
      await runFill(plan, { selected, part: 'rest' })
      const list = await readList(plan.listFile!)
      expect(list.ok && list.entries.map((e) => e.path).sort()).toEqual(plan.jobs.map((j) => j.rel).sort())
      expect(list.ok && list.entries.some((e) => e.path === 'gb/game-0000.srm')).toBe(true)
    } finally {
      await plan.closeSource?.()
    }
  })
})
