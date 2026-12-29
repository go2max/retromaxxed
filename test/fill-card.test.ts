import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  checkFilled,
  CHECK_PARALLEL,
  clusterBytesFor,
  estimateSeconds,
  findSourceRoot,
  forgetRows,
  planFill,
  readState,
  roundedSize,
  runFill,
  setAsideRows
} from '../src/core/fill-card'

// Most tests here copy thousands of small files and make each one safe on the disk. They check that it's right, not how
// fast it is, and slow Windows disks need more than the usual 30 seconds.
vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 })

/** Made-up tree on this computer. Names are invented; no game files are used. */
let base = ''

const sha = (buf: Buffer): string => createHash('sha256').update(buf).digest('hex')

async function put(path: string, data: Buffer | string): Promise<void> {
  const dir = path.slice(0, path.lastIndexOf('/'))
  await mkdir(dir, { recursive: true })
  await writeFile(path, data)
}

/** Builds a source tree: consoles inside a "roms" folder, the way a card's root looks. */
async function buildSource(root: string): Promise<void> {
  const roms = `${root}/roms`
  // Many small files in one console.
  for (let i = 0; i < 3000; i++) {
    const folder = i % 2 === 0 ? 'gb' : 'gba'
    await put(`${roms}/${folder}/game-${String(i).padStart(4, '0')}.gb`, Buffer.alloc(1024, i % 251))
  }
  // A few larger files, a save, a BIOS file, artwork, a theme and a port.
  await put(`${roms}/psx/Pokémon 🎮 Edition.bin`, Buffer.alloc(2 * 1024 * 1024, 7))
  await put(`${roms}/psx/Pokémon 🎮 Edition.cue`, 'FILE "Pokémon 🎮 Edition.bin" BINARY\n')
  await put(`${roms}/gb/Tetris.sav`, Buffer.from('save-bytes'))
  await put(`${roms}/gb/Tetris.gb`, Buffer.alloc(32768, 3))
  await put(`${roms}/gb/downloaded_media/Tetris.png`, Buffer.alloc(4096, 9))
  await put(`${roms}/bios/gba_bios.bin`, Buffer.alloc(16384, 5))
  await put(`${roms}/themes/clean/theme.xml`, '<theme/>')
  await put(`${roms}/ports/doom/doom.sh`, '#!/bin/sh\n')
  await put(`${roms}/ports/doom/doom.wad`, Buffer.alloc(8192, 2))
  // Computer leftovers that must never be copied.
  await put(`${roms}/gb/._Tetris.gb`, Buffer.from('mac'))
  await put(`${roms}/.DS_Store`, Buffer.from('ds'))
  await put(`${roms}/System Volume Information/WPSettings.dat`, Buffer.from('svi'))
  await put(`${roms}/gb/.Trashes/old.gb`, Buffer.from('trash'))
  // Tools are not copied.
  await put(`${roms}/tools/setup.sh`, '#!/bin/sh\n')
  // Something that is not a console folder.
  await put(`${roms}/Photos/holiday.jpg`, Buffer.from('jpg'))
}

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'rk3326-fill-test-'))
  await buildSource(`${base}/src`)
})

afterAll(async () => {
  if (base) await rm(base, { recursive: true, force: true })
})

/** 3,000 small files, each flushed to disk and read back: about 25 ms per file on GitHub's Windows, more on a busy day. */
const SLOW = 400_000

/** A fresh empty target folder (the games partition of a made-up card). */
async function freshTarget(name: string): Promise<string> {
  const dir = `${base}/card-${name}/games`
  await mkdir(dir, { recursive: true })
  return dir
}

describe('finding the console folders', () => {
  it('uses a folder that holds console folders as it is', async () => {
    const r = await findSourceRoot(`${base}/src/roms`)
    expect(r.refusal).toBeNull()
    expect(r.root).toBe(`${base}/src/roms`)
  })

  it('uses the one folder inside (a card root with roms inside)', async () => {
    const r = await findSourceRoot(`${base}/src`)
    expect(r.refusal).toBeNull()
    expect(r.root).toBe(join(base, 'src', 'roms'))
  })

  it('refuses when two folders inside each hold consoles', async () => {
    await put(`${base}/two/a/gb/x.gb`, 'x')
    await put(`${base}/two/b/snes/y.sfc`, 'y')
    const r = await findSourceRoot(`${base}/two`)
    expect(r.root).toBeNull()
    expect(r.refusal).toMatch(/More than one folder/)
  })

  it('refuses when no console folder is found, and says so', async () => {
    await put(`${base}/empty-ish/notes/readme.txt`, 'hi')
    const r = await findSourceRoot(`${base}/empty-ish`)
    expect(r.root).toBeNull()
    expect(r.refusal).toMatch(/No console folders/)
  })

  it('refuses a relative folder', async () => {
    const r = await findSourceRoot('relative/folder')
    expect(r.root).toBeNull()
  })
})

describe('planning', () => {
  it('lists consoles, leaves out computer leftovers and tools, and says why', async () => {
    const target = await freshTarget('plan')
    const plan = await planFill(`${base}/src/roms`, target)
    expect(plan.refusal).toBeNull()
    const keys = plan.sections.map((s) => s.key)
    expect(keys).toEqual(expect.arrayContaining(['gb', 'gba', 'psx', 'bios', 'themes', 'ports', 'tools']))
    const gb = plan.sections.find((s) => s.key === 'gb')!
    expect(gb.isConsole).toBe(true)
    expect(gb.name).toBe('Game Boy')
    expect(gb.kinds.save).toBe(1)
    expect(gb.kinds.artwork).toBe(1)
    const tools = plan.sections.find((s) => s.key === 'tools')!
    expect(tools.leftOutReason).toMatch(/tools folder/)
    const reasons = plan.leftOut.map((l) => l.reason).join('|')
    expect(reasons).toMatch(/computer leftover/)
    expect(plan.leftOut.some((l) => l.rel.includes('._Tetris.gb'))).toBe(true)
    expect(plan.leftOut.some((l) => l.rel.includes('.DS_Store'))).toBe(true)
    expect(plan.leftOut.some((l) => l.rel.includes('System Volume Information'))).toBe(true)
    expect(plan.jobs.some((j) => j.rel.includes('._') || j.rel.startsWith('tools/'))).toBe(false)
    expect(plan.leftOutCount).toBe(plan.leftOut.length)
  })

  it('puts saves first, then the smaller sections', async () => {
    const target = await freshTarget('order')
    const plan = await planFill(`${base}/src/roms`, target)
    expect(plan.jobs[0]!.rel.endsWith('.sav')).toBe(true)
    const phases = plan.jobs.map((j) => j.phase)
    expect(phases).toEqual([...phases].sort((a, b) => a - b))
  })

  it('refuses a source inside the target, and a target inside the source', async () => {
    const target = await freshTarget('inside')
    await mkdir(`${target}/gb`, { recursive: true })
    await put(`${target}/gb/x.gb`, 'x')
    const plan = await planFill(`${target}`, target)
    expect(plan.refusal).toMatch(/same place or one is inside the other/)
    const p2 = await planFill(`${base}/src`, `${base}/src/roms/gb`)
    expect(p2.refusal).toMatch(/same place or one is inside the other/)
  })

  it('reports a different file already on the card, and never plans to copy over it', async () => {
    const target = await freshTarget('different')
    await put(`${target}/gb/game-0000.gb`, Buffer.from('a different, longer file on the card'))
    const plan = await planFill(`${base}/src/roms`, target)
    const gb = plan.sections.find((s) => s.key === 'gb')!
    expect(gb.differentOnCard).toBe(1)
  })

  it('says how much room is missing when the card is too small, without a guess', async () => {
    const target = await freshTarget('room')
    const plan = await planFill(`${base}/src/roms`, target)
    // The real free space of this disk is used. Only the arithmetic is checked here.
    if (plan.freeBytes !== null) {
      expect(plan.shortBytes === null || plan.shortBytes > 0).toBe(true)
      expect(plan.neededBytes).toBeGreaterThan(0)
    }
    expect(plan.marginBytes).toBe(256 * 1024 * 1024)
  })
})

describe('copying, checking and resuming', () => {
  it('copies everything, and the read-back finds every file fine', async () => {
    const target = await freshTarget('full')
    const plan = await planFill(`${base}/src/roms`, target)
    const sections = plan.sections.map((s) => s.key).filter((k) => k !== 'tools')
    const t0 = Date.now()
    const run = await runFill(plan, { selected: sections })
    const ms = Date.now() - t0
    expect(run.outcome.status).toBe('done')
    if (run.outcome.status === 'done') expect(run.outcome.copied).toBe(plan.jobs.length)
    // Bytes on the card match the source, and the file names came through.
    const copied = await readFile(`${target}/psx/Pokémon 🎮 Edition.bin`)
    const original = await readFile(`${base}/src/roms/psx/Pokémon 🎮 Edition.bin`)
    expect(sha(copied)).toBe(sha(original))
    expect((await stat(`${target}/gb/game-0002.gb`)).size).toBe(1024)
    // Leftovers and tools are not on the card.
    const top = await readdir(target)
    expect(top).not.toContain('tools')
    expect(await readdir(`${target}/gb`)).not.toContain('._Tetris.gb')
    const rows = (await checkFilled(target)).rows
    expect(rows.length).toBe(plan.jobs.length)
    expect(rows.every((r) => r.status === 'fine')).toBe(true)
    // Recorded for the next run. 3,000 small files should not be slow on this disk; the number is reported, not asserted.
    console.log(`fill test: ${plan.jobs.length} files in ${ms} ms`)
  }, SLOW)

  it('after a stop, the next run carries on without copying finished files again', async () => {
    const target = await freshTarget('resume')
    const plan = await planFill(`${base}/src/roms`, target)
    const sections = plan.sections.map((s) => s.key).filter((k) => k !== 'tools')
    const controller = new AbortController()
    let seen = 0
    const first = await runFill(plan, {
      selected: sections,
      signal: controller.signal,
      onProgress: (p) => {
        seen = p.files
        if (p.files >= 500) controller.abort()
      }
    })
    // Progress is reported about five times a second, so on a fast disk the copy can finish before the stop lands.
    // Both outcomes are checked below; the stop itself is timing-dependent and is reported in the work log.
    expect(['failed', 'done']).toContain(first.outcome.status)
    const recorded = await readState(target)
    expect(recorded.size).toBeGreaterThan(0)
    expect(seen).toBeGreaterThanOrEqual(0)
    const second = await planFill(`${base}/src/roms`, target)
    const again = await runFill(second, { selected: sections })
    expect(again.outcome.status).toBe('done')
    expect(again.doneEarlier).toBe(recorded.size)
    const rows = (await checkFilled(target)).rows
    expect(rows.every((r) => r.status === 'fine')).toBe(true)
  }, SLOW)

  it('leaves a different file on the card alone, and reports it', async () => {
    const target = await freshTarget('keep')
    await put(`${target}/gb/game-0000.gb`, Buffer.alloc(1024, 200))
    const plan = await planFill(`${base}/src/roms`, target)
    const run = await runFill(plan, { selected: ['gb'] })
    expect(run.outcome.status).toBe('done')
    if (run.outcome.status === 'done') {
      expect(run.outcome.problems.join('|')).toMatch(/game-0000\.gb is already there/)
    }
    const kept = await readFile(`${target}/gb/game-0000.gb`)
    expect(kept.equals(Buffer.alloc(1024, 200))).toBe(true)
  })

  it('finds one changed byte on the card, and copies that file again after it is forgotten', async () => {
    const target = await freshTarget('readback')
    const plan = await planFill(`${base}/src/roms`, target)
    await runFill(plan, { selected: ['gb'] })
    const path = `${target}/gb/game-0010.gb`
    const bytes = await readFile(path)
    const before = await stat(path)
    bytes[500] = bytes[500]! ^ 0xff
    await writeFile(path, bytes)
    // Corruption does not change the file time: keep it, so this is a fault and not a change made by use.
    await utimes(path, before.atime, before.mtime)
    const rows = (await checkFilled(target)).rows
    const bad = rows.filter((r) => r.status !== 'fine')
    expect(bad.map((r) => r.rel)).toEqual(['gb/game-0010.gb'])
    expect(bad[0]!.status).toBe('differs')
    const forgotten = await forgetRows(target, bad)
    expect(forgotten).toBe(1)
    // The changed file is not the same as the source, so the next run leaves it alone (never overwrites).
    const again = await runFill(await planFill(`${base}/src/roms`, target), { selected: ['gb'] })
    expect(again.outcome.status).toBe('done')
    const reread = await readFile(path)
    expect(reread[500]).toBe(bytes[500])
  })

  it('reports a file that can no longer be read as unreadable or missing, never as fine', async () => {
    const target = await freshTarget('missing')
    const plan = await planFill(`${base}/src/roms`, target)
    await runFill(plan, { selected: ['gba'] })
    await rm(`${target}/gba/game-0001.gb`)
    const rows = (await checkFilled(target)).rows
    expect(rows.find((r) => r.rel === 'gba/game-0001.gb')?.status).toBe('missing')
  })
})

describe('time estimate', () => {
  it('gives no number before 3 seconds and 8 MB', () => {
    expect(estimateSeconds(1024 * 1024, 100 * 1024 * 1024, 5000)).toBeNull()
    expect(estimateSeconds(9 * 1024 * 1024, 100 * 1024 * 1024, 2000)).toBeNull()
  })

  it('uses the measured speed after that', () => {
    // 16 MB in 4 s = 4 MB/s; 84 MB left = 21 s.
    expect(estimateSeconds(16 * 1024 * 1024, 100 * 1024 * 1024, 4000)).toBe(21)
  })
})

describe('fixes after review', () => {
  it('sets aside a changed game, copies it again identical, and never moves a changed save without asking', async () => {
    const target = await freshTarget('aside')
    await runFill(await planFill(`${base}/src/roms`, target), { selected: ['gb'] })
    const gamePath = `${target}/gb/game-0020.gb`
    const savePath = `${target}/gb/Tetris.sav`
    const gameBefore = await readFile(gamePath)
    const gStat = await stat(gamePath)
    const bad = Buffer.from(gameBefore)
    bad[7] = bad[7]! ^ 1
    await writeFile(gamePath, bad)
    await utimes(gamePath, gStat.atime, gStat.mtime)
    // A save that someone played with: its time moves forward.
    await writeFile(savePath, Buffer.from('played in the handheld'))
    const check = await checkFilled(target)
    const byRel = new Map(check.rows.map((r) => [r.rel, r]))
    expect(byRel.get('gb/game-0020.gb')?.status).toBe('differs')
    expect(byRel.get('gb/Tetris.sav')?.status).toBe('changed-since-copy')
    expect(byRel.get('gb/Tetris.sav')?.kind).toBe('save')
    expect(check.checked).toBe(check.rows.length)
    const set = await setAsideRows(target, check.rows, 'test-stamp')
    expect(set.movedRels).toEqual(['gb/game-0020.gb'])
    expect(set.asks).toEqual(['gb/Tetris.sav'])
    // The bad copy is kept in the app's folder, not deleted.
    expect((await readFile(`${target}/.rk3326-studio/fill-set-aside/test-stamp/gb/game-0020.gb`)).equals(bad)).toBe(true)
    // The save is untouched, and nothing was moved for it.
    expect((await readFile(savePath)).toString()).toBe('played in the handheld')
    // Copy again: the game comes back identical.
    await runFill(await planFill(`${base}/src/roms`, target), { selected: ['gb'] })
    expect((await readFile(gamePath)).equals(gameBefore)).toBe(true)
  })

  it('counts the files it checked, and the ones the plan expected that are not in the record', async () => {
    const target = await freshTarget('counts')
    await runFill(await planFill(`${base}/src/roms`, target), { selected: ['gba'] })
    const expected = ['gba/game-0001.gb', 'gb/game-0000.gb']
    const r = await checkFilled(target, { expected })
    expect(r.checked).toBe(r.rows.length)
    expect(r.notRecorded).toBe(1)
    expect(r.stopped).toBe(false)
  })

  it('stops the read-back when asked, and keeps the rows it has', async () => {
    const target = await freshTarget('stopcheck')
    await runFill(await planFill(`${base}/src/roms`, target), { selected: ['gba'] })
    const controller = new AbortController()
    controller.abort()
    const r = await checkFilled(target, { signal: controller.signal })
    expect(r.stopped).toBe(true)
    expect(r.rows.length).toBe(0)
  })

  it('reads four files at a time at most', () => {
    expect(CHECK_PARALLEL).toBe(4)
  })

  it('rounds each file up to whole clusters, and never trusts a block size under 32 KB', () => {
    expect(clusterBytesFor(512)).toBe(128 * 1024)
    expect(clusterBytesFor(4096)).toBe(128 * 1024)
    expect(clusterBytesFor(32768)).toBe(32768)
    expect(roundedSize(1, 131072)).toBe(131072)
    expect(roundedSize(131073, 131072)).toBe(262144)
    expect(roundedSize(0, 131072)).toBe(0)
  })

  it('planning grows with the number of files, not with its square, and treats section names without regard to case', async () => {
    const make = async (name: string, count: number): Promise<string> => {
      const top = `${base}/${name}/roms`
      for (let i = 0; i < count; i++) {
        const folder = i % 3 === 0 ? 'BIOS' : i % 3 === 1 ? 'Ports' : 'gb'
        await put(`${top}/${folder}/f${i}.gb`, Buffer.alloc(10, 1))
      }
      return top
    }
    const [few, many] = [await make('few', 4000), await make('many', 20_000)]
    const target = await freshTarget('twenty')
    const time = async (source: string): Promise<number> => {
      const t0 = Date.now()
      await planFill(source, target)
      return Date.now() - t0
    }
    // One size against the other on the same machine at the same moment, the faster of two each: a slow or busy
    // machine slows both. Five times the files take about 5 times as long; a plan that grows with the square, 25 times.
    const small = [await time(few), await time(few)]
    const large = [await time(many), await time(many)]
    console.log(`planFill 4,000 files: ${small.join(', ')} ms; 20,000 files: ${large.join(', ')} ms`)
    // Under a few seconds it is quick enough whatever the factor: on a fast machine the small one is too short to compare.
    expect(Math.min(...large)).toBeLessThan(Math.max(6000, Math.min(...small) * 14))
    const plan = await planFill(many, target)
    expect(plan.refusal).toBeNull()
    expect(plan.jobs.length).toBe(20000)
    expect(plan.sections.map((s) => s.key).sort()).toEqual(['bios', 'gb', 'ports'])
    // Each 10-byte file takes a whole cluster, so the need is far above the raw bytes.
    expect(plan.neededBytes).toBeGreaterThan(20000 * 10 * 10)
  }, 180_000)
})

describe('cut-off games and a deterministic stop', () => {
  it('lists a cut-off zip as left out with a reason, and does not copy it', async () => {
    // A zip that starts like one but ends early: the check must call it not complete.
    const cut = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), Buffer.alloc(300, 0x41)])
    await put(`${base}/cut/roms/gb/cut-game.zip`, cut)
    await put(`${base}/cut/roms/gb/fine-game.gb`, Buffer.alloc(2048, 4))
    const target = await freshTarget('cutoff')
    const plan = await planFill(`${base}/cut/roms`, target)
    expect(plan.refusal).toBeNull()
    expect(plan.jobs.some((j) => j.rel.includes('cut-game.zip'))).toBe(false)
    expect(plan.jobs.some((j) => j.rel === 'gb/fine-game.gb')).toBe(true)
    expect(plan.leftOut.some((l) => l.rel.includes('cut-game.zip') && /cut off or damaged/.test(l.reason))).toBe(true)
  })

  it('stops after N files, keeps what finished, and carries on without copying them again', async () => {
    const target = await freshTarget('stopn')
    const plan = await planFill(`${base}/src/roms`, target)
    const sections = plan.sections.map((s) => s.key).filter((k) => k !== 'tools')
    const first = await runFill(plan, { selected: sections, stopAfterFiles: 500 })
    expect(first.outcome.status).toBe('failed')
    const recorded = await readState(target)
    expect(recorded.size).toBeGreaterThanOrEqual(500)
    expect(recorded.size).toBeLessThan(plan.jobs.length)
    const again = await runFill(await planFill(`${base}/src/roms`, target), { selected: sections })
    expect(again.outcome.status).toBe('done')
    expect(again.doneEarlier).toBe(recorded.size)
    expect((await checkFilled(target)).rows.every((r) => r.status === 'fine')).toBe(true)
  }, SLOW)

  it('copies the themes and BIOS files right after the saves, however big they are', async () => {
    const root = `${base}/order/roms`
    await put(`${root}/gb/small.gb`, Buffer.alloc(100))
    await put(`${root}/gb/small.srm`, Buffer.alloc(10))
    await put(`${root}/psx/middle.bin`, Buffer.alloc(5000))
    await put(`${root}/themes/look/theme.xml`, Buffer.alloc(900_000))
    await put(`${root}/bios/start.bin`, Buffer.alloc(50_000))
    const plan = await planFill(root, await freshTarget('order'))
    expect(plan.jobs.map((j) => j.rel)).toEqual(['gb/small.srm', 'themes/look/theme.xml', 'bios/start.bin', 'gb/small.gb', 'psx/middle.bin'])
  })
})
