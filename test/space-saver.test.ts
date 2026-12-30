import { lstat, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { APPLE_DOUBLE_MARK } from '../src/core/mac-leftovers'
import { gatherSpaceSaver, summariseSpaceSaver, type SourceInput } from '../src/core/space-saver'
import type { Drive } from '../src/core/types'

let root: string
let games: string
let drive: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-saver-'))
  games = join(root, 'EASYROMS')
  await mkdir(games, { recursive: true })
  drive = {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 31_000_000_000, mountPath: games }]
  }
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function put(rel: string, content: string | Buffer): Promise<void> {
  const abs = join(games, ...rel.split('/'))
  await mkdir(join(abs, '..'), { recursive: true })
  await writeFile(abs, content)
}

/** Every file's path, size and time, so a look can be shown to change nothing. */
async function snapshot(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    const rel = prefix + entry.name
    const info = await lstat(abs)
    out.push(`${rel} ${info.size} ${info.mtimeMs}`)
    if (entry.isDirectory()) out.push(...(await snapshot(abs, rel + '/')))
  }
  return out.sort()
}

function line(report: ReturnType<typeof summariseSpaceSaver>, id: string) {
  const found = report.lines.find((l) => l.id === id)
  if (!found) throw new Error(`no line ${id}`)
  return found
}

describe('summariseSpaceSaver (made-up numbers)', () => {
  const input = (partial: Partial<SourceInput> & Pick<SourceInput, 'id'>): SourceInput => ({
    label: partial.id,
    sureness: 'safe',
    where: 'somewhere',
    files: [],
    problem: null,
    ...partial
  })

  it('counts a file once even when two lines could reach it, and the safe line claims it first', () => {
    const report = summariseSpaceSaver([
      input({ id: 'duplicates', sureness: 'your-choice', files: [{ path: 'gba/a.png', bytes: 10 }, { path: 'gba/b.gba', bytes: 100 }] }),
      input({ id: 'unused-pictures', sureness: 'safe', files: [{ path: 'gba/a.png', bytes: 10 }] })
    ])
    expect(report.totalBytes).toBe(110)
    expect(report.totalFiles).toBe(2)
    expect(line(report, 'unused-pictures').bytes).toBe(10)
    expect(line(report, 'duplicates').bytes).toBe(100)
  })

  it('never shows a source that could not be read as 0, and keeps it out of the total', () => {
    const report = summariseSpaceSaver([
      input({ id: 'mac-leftovers', files: null, problem: 'The card could not be read.' }),
      input({ id: 'unused-pictures', files: [{ path: 'x.png', bytes: 5 }] })
    ])
    const broken = line(report, 'mac-leftovers')
    expect(broken.status).toBe('unreadable')
    expect(broken.bytes).toBe(0)
    expect(report.lines[report.lines.length - 1]!.id).toBe('mac-leftovers')
    expect(report.totalBytes).toBe(5)
  })

  it('marks a line partial when something was skipped, even when some of it was found', () => {
    const report = summariseSpaceSaver([input({ id: 'unused-videos', sureness: 'your-choice', files: [{ path: 'v.mp4', bytes: 7 }], problem: 'Some folders were skipped.' })])
    expect(line(report, 'unused-videos').status).toBe('partial')
    expect(line(report, 'unused-videos').bytes).toBe(7)
  })

  it('sorts readable lines biggest first, then empty ones, then unreadable ones', () => {
    const report = summariseSpaceSaver([
      input({ id: 'mac-leftovers', files: null }),
      input({ id: 'unused-videos', sureness: 'your-choice', files: [] }),
      input({ id: 'unused-pictures', files: [{ path: 'a', bytes: 3 }] }),
      input({ id: 'duplicates', sureness: 'your-choice', files: [{ path: 'b', bytes: 9 }] })
    ])
    expect(report.lines.map((l) => l.id)).toEqual(['duplicates', 'unused-pictures', 'unused-videos', 'mac-leftovers'])
    expect(line(report, 'unused-videos').status).toBe('nothing')
  })

  it('adds up 10,000 files without losing any', () => {
    const files = Array.from({ length: 10_000 }, (_, i) => ({ path: `gba/game${i}.png`, bytes: 1 }))
    const report = summariseSpaceSaver([input({ id: 'unused-pictures', files }), input({ id: 'mac-leftovers', files })])
    expect(report.totalFiles).toBe(10_000)
    expect(report.totalBytes).toBe(10_000)
  })
})

describe('gatherSpaceSaver on a card shaped like a real one', () => {
  it('finds duplicates, unused pictures and Mac leftovers with the sizes of the real files', async () => {
    await put('gba/Alpha (USA).gba', 'a'.repeat(100))
    await put('gba/Alpha (USA) (Rev 2).gba', 'e'.repeat(80))
    await put('gba/Beta (USA).gba', 'b'.repeat(40))
    await put('gba/images/Old Art-image.png', 'p'.repeat(50))
    await put('gba/gamelist.xml', '<gameList><game><path>./Beta (USA).gba</path><name>Beta</name></game></gameList>')
    await put('gba/._Alpha (USA).gba', Buffer.concat([APPLE_DOUBLE_MARK, Buffer.alloc(20)]))
    await put('gba/.DS_Store', Buffer.alloc(12))

    const before = await snapshot(root)
    const report = summariseSpaceSaver(await gatherSpaceSaver(drive))
    expect(await snapshot(root)).toEqual(before)

    const dup = line(report, 'duplicates')
    expect(dup.status).toBe('found')
    // The newer revision is kept, for a stated reason, so the older copy is the one suggested.
    expect(dup.bytes).toBe(100)
    expect(dup.files).toBe(1)

    const pictures = line(report, 'unused-pictures')
    expect(pictures.bytes).toBe(50)
    expect(pictures.sureness).toBe('safe')
    expect(line(report, 'unused-videos').status).toBe('nothing')
    expect(report.totalBytes).toBe(dup.bytes + pictures.bytes + line(report, 'mac-leftovers').bytes)
    expect(report.notes.some((n) => /archive folder/.test(n))).toBe(true)
  })

  it('never suggests a copy that has a save, or the copy it would keep', async () => {
    await put('gba/Alpha (USA).gba', 'a'.repeat(100))
    await put('gba/Alpha (Europe).gba', 'e'.repeat(80))
    await put('gba/Alpha (Japan).gba', 'j'.repeat(60))
    await put('gba/Alpha (USA).sav', 'save')
    const report = summariseSpaceSaver(await gatherSpaceSaver(drive))
    const dup = line(report, 'duplicates')
    // The copy with a save is kept, so the other two are suggested; none of the saves are.
    expect(dup.files).toBeLessThanOrEqual(2)
    expect(dup.bytes).toBeLessThanOrEqual(140)
    expect(JSON.stringify(report)).not.toMatch(/\.sav/)
  })

  it('says a line could not be read when its game list is damaged, never 0', async () => {
    await put('gba/images/Old Art-image.png', 'p'.repeat(50))
    await put('gba/gamelist.xml', '<gameList><game><path>./Alpha.gba')
    const report = summariseSpaceSaver(await gatherSpaceSaver(drive))
    const pictures = line(report, 'unused-pictures')
    expect(pictures.status).not.toBe('found')
    expect(pictures.problem).toBeTruthy()
    expect(JSON.stringify(report.lines)).not.toMatch(/"path"/)
  })

  it('reports every line as unreadable when the card is not a removable card', async () => {
    const report = summariseSpaceSaver(await gatherSpaceSaver({ ...drive, removable: false }))
    expect(report.lines.every((l) => l.status === 'unreadable')).toBe(true)
    expect(report.totalBytes).toBe(0)
  })

  it('lists 10,000 games and finds the copies among them', async () => {
    for (let i = 0; i < 5_000; i++) {
      await put(`gba/Game ${i} (USA).gba`, 'x')
      await put(`gba/Game ${i} (USA) (Rev 2).gba`, 'y')
    }
    const started = Date.now()
    const report = summariseSpaceSaver(await gatherSpaceSaver(drive))
    expect(Date.now() - started).toBeLessThan(120_000)
    expect(line(report, 'duplicates').files).toBe(5_000)
  }, 180_000)
})
