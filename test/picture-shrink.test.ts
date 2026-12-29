import { createHash } from 'node:crypto'
import { rmSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyPictureResize, MAX_RESIZE_BATCH, undoChange } from '../src/core/changes'
import { fitWithin } from '../src/core/picture-change'
import { orientedSize, readPictureHeader, type PictureHeader } from '../src/core/personal-photos'
import {
  MAX_SHOWN_CHANGES,
  planShrink,
  prepareShrink,
  writeShrink,
  type PictureCodec,
  type ShrinkPlan,
  type ShrinkScan
} from '../src/core/picture-shrink'
import type { Drive } from '../src/core/types'

/*
 * Make pictures smaller. Each test builds a small card in a temporary folder. Pictures are real PNG headers (with
 * made-up pixels), and the codec is a stand-in that writes a PNG or JPEG header at the size asked for. The Electron
 * resizer is checked separately, in the real app (see the work log).
 */

let root: string
let games: string
let drive: Drive

/** A PNG with a correct header and, optionally, an EXIF orientation and extra bytes that mark it as damaged. */
function png(width: number, height: number, { orientation = 1, tail = 'pixels' + '.'.repeat(4000) }: { orientation?: number; tail?: string } = {}): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    return Buffer.concat([len, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)]
  if (orientation !== 1) parts.push(chunk('eXIf', tiff(orientation)))
  parts.push(chunk('IDAT', Buffer.from(tail, 'latin1')), chunk('IEND', Buffer.alloc(0)))
  return Buffer.concat(parts)
}

/** A little-endian TIFF block holding one orientation tag, as an eXIf chunk does. */
function tiff(orientation: number): Buffer {
  // Header (8 bytes), one entry count (2), one 12-byte entry, and no next folder (4): 26 bytes.
  const t = Buffer.alloc(26)
  t.write('II', 0, 'latin1')
  t.writeUInt16LE(42, 2)
  t.writeUInt32LE(8, 4)
  t.writeUInt16LE(1, 8)
  t.writeUInt16LE(0x0112, 10)
  t.writeUInt16LE(3, 12)
  t.writeUInt32LE(1, 14)
  t.writeUInt16LE(orientation, 18)
  t.writeUInt32LE(0, 22)
  return t
}

/** A JPEG with a correct frame header. `padding` adds a comment segment, like the pixel data of a real photo. */
function jpeg(width: number, height: number, padding = 0): Buffer {
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])
  const com = padding > 0 ? Buffer.concat([Buffer.from([0xff, 0xfe, (padding + 2) >> 8, (padding + 2) & 0xff]), Buffer.alloc(padding, 0x41)]) : Buffer.alloc(0)
  return Buffer.concat([Buffer.from([0xff, 0xd8]), com, sof, Buffer.from([0xff, 0xd9])])
}

/** The stand-in codec: a damaged picture (its bytes say BROKEN) can't be decoded; a copy has the planned header. */
const codec: PictureCodec = {
  decode(bytes, header) {
    if (Buffer.from(bytes).includes('BROKEN')) return null
    return orientedSize(header.width, header.height, header.orientation)
  },
  resize(_bytes, header, to) {
    return header.type === 'png' ? png(to.width, to.height, { tail: 'small' }) : jpeg(to.width, to.height)
  }
}

function gameList(entries: { path: string; name: string; image?: string }[]): string {
  const body = entries
    .map((e) => ` <game>\n  <path>${e.path}</path>\n  <name>${e.name}</name>${e.image ? `\n  <image>${e.image}</image>` : ''}\n </game>`)
    .join('\n')
  return `<?xml version="1.0"?>\n<gameList>\n${body}\n</gameList>\n`
}

/** Writes one console: its games (ROM files), its list, and the pictures named in the list. */
async function console_(folder: string, entries: { file: string; name: string; image?: string }[], pictures: Record<string, Buffer | string>) {
  await mkdir(join(games, folder, 'images'), { recursive: true })
  for (const e of entries) await writeFile(join(games, folder, e.file), 'rom')
  await writeFile(join(games, folder, 'gamelist.xml'), gameList(entries.map((e) => ({ path: './' + e.file, name: e.name, image: e.image }))))
  for (const [rel, data] of Object.entries(pictures)) {
    await mkdir(join(games, folder, rel, '..'), { recursive: true })
    await writeFile(join(games, folder, rel), data)
  }
}

function makeDrive(): Drive {
  return {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
  }
}

async function digest(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const walk = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) await walk(p)
      else out[p.slice(games.length + 1).split('\\').join('/')] = createHash('sha256').update(await readFile(p)).digest('hex')
    }
  }
  await walk(dir)
  return out
}

async function scan(size: 320 | 480 = 480, c: PictureCodec = codec, signal?: AbortSignal): Promise<ShrinkPlan> {
  const r: ShrinkScan = await planShrink(drive, size, c, { signal })
  if (!r.ok) throw new Error(r.reason)
  return r.plan
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-shrink-'))
  games = join(root, 'EASYROMS')
  await mkdir(games, { recursive: true })
  drive = makeDrive()
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

// ---- The sizes ----

describe('sizes', () => {
  it('scales a 1200 px wide picture to 480 px wide, keeping its proportions', () => {
    expect(fitWithin(1200, 600, 480)).toEqual({ width: 480, height: 240 })
    expect(fitWithin(1200, 900, 320)).toEqual({ width: 320, height: 240 })
  })

  it('never enlarges: a 200 px wide picture is unchanged', () => {
    expect(fitWithin(200, 300, 480)).toEqual({ width: 200, height: 300 })
    expect(fitWithin(200, 300, 320)).toEqual({ width: 200, height: 300 })
  })
})

// ---- Real-shaped card: the preview ----

describe('preview', () => {
  it('shows a 1200 px wide picture going to 480 px wide, and leaves a 200 px wide one alone', async () => {
    await console_(
      'snes',
      [
        { file: 'Big.sfc', name: 'Big', image: './images/big.png' },
        { file: 'Small.sfc', name: 'Small', image: './images/small.png' }
      ],
      { 'images/big.png': png(1200, 600), 'images/small.png': png(200, 300) }
    )
    const plan = await scan(480)
    expect(plan.counts.toShrink).toBe(1)
    expect(plan.counts.fine).toBe(1)
    expect(plan.batch.map((c) => [c.path, c.after])).toEqual([['snes/images/big.png', { width: 480, height: 240 }]])
    expect(plan.rows.find((r) => r.path === 'snes/images/big.png')?.state).toBe('to-shrink')
    expect(plan.rows.find((r) => r.path === 'snes/images/small.png')).toBeUndefined()
  })

  it('lists a damaged picture, leaves it as it is, and still changes the others', async () => {
    await console_(
      'snes',
      [
        { file: 'Broken.sfc', name: 'Broken', image: './images/broken.png' },
        { file: 'Good.sfc', name: 'Good', image: './images/good.png' }
      ],
      { 'images/broken.png': png(1200, 600, { tail: 'BROKEN' }), 'images/good.png': png(900, 900) }
    )
    const before = await digest(games)
    const plan = await scan(480)
    expect(plan.counts.damaged).toBe(1)
    expect(plan.counts.toShrink).toBe(1)
    const listed = plan.rows.find((r) => r.path === 'snes/images/broken.png')
    expect(listed?.state).toBe('damaged')
    expect(listed?.reason).toMatch(/could not be opened/)
    const prep = await prepareShrink(drive, plan, codec)
    expect(prep.ok).toBe(true)
    if (!prep.ok) return
    expect(prep.edits.map((e) => e.path)).toEqual(['snes/images/good.png'])
    expect(await digest(games)).toEqual(before)
  })

  it('lists a picture that cannot be read, a picture that is missing, and a folder named like a picture', async () => {
    await console_(
      'nes',
      [
        { file: 'A.nes', name: 'A', image: './images/a.png' },
        { file: 'B.nes', name: 'B', image: './images/gone.png' },
        { file: 'C.nes', name: 'C', image: './images/folder.png' },
        { file: 'D.nes', name: 'D', image: './images/text.png' }
      ],
      { 'images/a.png': png(900, 900), 'images/text.png': 'not a picture at all' }
    )
    await mkdir(join(games, 'nes', 'images', 'folder.png'), { recursive: true })
    const plan = await scan(480)
    const state = (p: string) => plan.rows.find((r) => r.path === 'nes/' + p)?.state
    expect(state('images/gone.png')).toBe('missing')
    expect(state('images/folder.png')).toBe('not-a-file')
    expect(state('images/text.png')).toBe('unreadable')
    expect(plan.counts.toShrink).toBe(1)
  })

  it('refuses a picture whose header says it is far too large, and lists it', async () => {
    await console_('nes', [{ file: 'Huge.nes', name: 'Huge', image: './images/huge.png' }], { 'images/huge.png': png(50_000, 50_000) })
    const plan = await scan(480)
    expect(plan.rows.find((r) => r.path === 'nes/images/huge.png')?.state).toBe('too-large')
    expect(plan.counts.toShrink).toBe(0)
  })

  it('makes a shared picture once: two games use it, and one change covers it', async () => {
    await console_(
      'snes',
      [
        { file: 'One.sfc', name: 'One', image: './images/shared.png' },
        { file: 'Two.sfc', name: 'Two', image: './images/shared.png' }
      ],
      { 'images/shared.png': png(1000, 500) }
    )
    const plan = await scan(480)
    expect(plan.batch).toHaveLength(1)
    expect(plan.counts.toShrink).toBe(1)
    const prep = await prepareShrink(drive, plan, codec)
    expect(prep.ok && prep.edits.length).toBe(1)
  })

  it('never reads or changes the card while looking', async () => {
    await console_('snes', [{ file: 'A.sfc', name: 'A', image: './images/a.png' }], { 'images/a.png': png(1200, 600) })
    const before = await digest(games)
    await scan(320)
    await scan(480)
    expect(await digest(games)).toEqual(before)
  })

  it('stops with no plan when the person presses Stop', async () => {
    await console_('snes', [{ file: 'A.sfc', name: 'A', image: './images/a.png' }], { 'images/a.png': png(1200, 600) })
    const ac = new AbortController()
    ac.abort()
    const r = await planShrink(drive, 480, codec, { signal: ac.signal })
    expect(r).toEqual({ ok: false, reason: 'stopped' })
  })

  it('uses the photo rotation mark: a picture stored sideways is judged by its turned size', async () => {
    // Stored 600 wide and 400 high with orientation 6: it shows as 400 wide and 600 high, so it is too tall for 480.
    await console_('snes', [{ file: 'Phone.sfc', name: 'Phone', image: './images/phone.png' }], { 'images/phone.png': png(600, 400, { orientation: 6 }) })
    const plan = await scan(480)
    const row = plan.batch[0]
    expect(row?.before).toEqual({ width: 400, height: 600 })
    expect(row?.after).toEqual({ width: 320, height: 480 })
  })

  it('reports a list it cannot read, and says so, without checking its pictures', async () => {
    await console_('snes', [{ file: 'A.sfc', name: 'A', image: './images/a.png' }], { 'images/a.png': png(1200, 600) })
    await writeFile(join(games, 'snes', 'gamelist.xml'), Buffer.from([0xff, 0xfe, 0x00, 0x01, 0xc3]))
    const plan = await scan(480)
    expect(plan.consoleProblems.join(' ')).toMatch(/can't be read/)
    expect(plan.batch).toHaveLength(0)
  })

  it('refuses a picture path that points outside the card', async () => {
    await console_('snes', [{ file: 'A.sfc', name: 'A', image: '../../outside.png' }], {})
    const plan = await scan(480)
    expect(plan.rows.some((r) => r.state === 'not-a-file' && /outside/.test(r.reason))).toBe(true)
  })

  it('plans 5,000 pictures quickly, changes at most one batch, and says how many are left', async () => {
    const entries: { file: string; name: string; image: string }[] = []
    const pictures: Record<string, Buffer> = {}
    for (let i = 0; i < 5000; i++) {
      entries.push({ file: `G${i}.sfc`, name: `Game ${i}`, image: `./images/p${i}.png` })
      pictures[`images/p${i}.png`] = png(800, 600)
    }
    await console_('snes', entries, pictures)
    const started = Date.now()
    const plan = await scan(480)
    const seconds = (Date.now() - started) / 1000
    expect(plan.counts.toShrink).toBe(5000)
    expect(plan.batch).toHaveLength(MAX_RESIZE_BATCH)
    expect(plan.left).toBe(5000 - MAX_RESIZE_BATCH)
    expect(plan.rows.filter((r) => r.state === 'to-shrink').length).toBeLessThanOrEqual(MAX_SHOWN_CHANGES)
    // Reported, not a pass/fail limit: the number is in the work log.
    console.log(`planned 5,000 pictures in ${seconds.toFixed(1)} s`)
  }, 300_000)
})

// ---- Writing, undo, and the things that must not happen ----

describe('apply and undo', () => {
  it('writes smaller pictures with the same names, leaves the list alone, and Undo gives back identical files', async () => {
    await console_(
      'snes',
      [
        { file: 'A.sfc', name: 'A', image: './images/a.png' },
        { file: 'B.sfc', name: 'B', image: './images/b.jpg' }
      ],
      { 'images/a.png': png(1200, 600), 'images/b.jpg': jpeg(1000, 1000, 6000) }
    )
    const before = await digest(games)
    const plan = await scan(480)
    const prep = await prepareShrink(drive, plan, codec)
    expect(prep.ok).toBe(true)
    if (!prep.ok) return
    const out = await writeShrink(drive, plan, prep, 'Make 2 pictures smaller (480 px)')
    expect(out.status).toBe('done')
    if (out.status !== 'done') return
    expect((await readPictureHeader(await readFile(join(games, 'snes/images/a.png'))))).toMatchObject({ width: 480, height: 240 })
    expect((await readPictureHeader(await readFile(join(games, 'snes/images/b.jpg'))))).toMatchObject({ type: 'jpeg', width: 480, height: 480 })
    // The list is byte for byte the same; only the two pictures changed.
    const now = await digest(games)
    expect(now['snes/gamelist.xml']).toBe(before['snes/gamelist.xml'])
    expect(now['snes/images/a.png']).not.toBe(before['snes/images/a.png'])
    expect(now['snes/images/b.jpg']).not.toBe(before['snes/images/b.jpg'])

    const undo = await undoChange(drive, out.changeId)
    expect(undo.status).toBe('done')
    // The card's files are identical to before. The app's own folder keeps the saved originals (as every change does).
    const cardOnly = (d: Record<string, string>) => Object.fromEntries(Object.entries(d).filter(([k]) => !k.startsWith('.rk3326-studio/')))
    expect(cardOnly(await digest(games))).toEqual(cardOnly(before))
  })

  it('refuses a picture that changed after the preview, and writes nothing', async () => {
    await console_('snes', [{ file: 'A.sfc', name: 'A', image: './images/a.png' }], { 'images/a.png': png(1200, 600) })
    const plan = await scan(480)
    await writeFile(join(games, 'snes/images/a.png'), png(1200, 600, { tail: 'changed by someone else' }))
    const changed = await digest(games)
    const prep = await prepareShrink(drive, plan, codec)
    expect(prep.ok).toBe(false)
    expect(await digest(games)).toEqual(changed)
  })

  it('puts the earlier pictures back when the card is pulled halfway through the write', async () => {
    // Four pictures. The third is in its own folder, which is removed once two have been written: the write fails there.
    await console_(
      'snes',
      [
        { file: 'G0.sfc', name: 'G0', image: './images/p0.png' },
        { file: 'G1.sfc', name: 'G1', image: './images/p1.png' },
        { file: 'G2.sfc', name: 'G2', image: './images/sub/p2.png' }
      ],
      { 'images/p0.png': png(1200, 600, { tail: 'zero' + '.'.repeat(4000) }), 'images/p1.png': png(1200, 600, { tail: 'one' + '.'.repeat(4000) }), 'images/sub/p2.png': png(1200, 600, { tail: 'two' + '.'.repeat(4000) }) }
    )
    const before = await digest(games)
    const plan = await scan(480)
    const prep = await prepareShrink(drive, plan, codec)
    expect(prep.ok).toBe(true)
    if (!prep.ok) return
    const outcome = await applyPictureResize(drive, { label: 'EASYROMS', title: 'pulled halfway', edits: prep.edits }, (p) => {
      if (p.done === 2) rmSync(join(games, 'snes', 'images', 'sub'), { recursive: true, force: true })
    })
    expect(outcome.status).not.toBe('done')
    const after = await digest(games)
    expect(after['snes/images/p0.png']).toBe(before['snes/images/p0.png'])
    expect(after['snes/images/p1.png']).toBe(before['snes/images/p1.png'])
    expect(after['snes/gamelist.xml']).toBe(before['snes/gamelist.xml'])
    expect(after['snes/images/sub/p2.png']).toBeUndefined()
  })

  it('refuses a change over the batch size, and never writes a file over a list', async () => {
    const edits = Array.from({ length: MAX_RESIZE_BATCH + 1 }, (_, i) => ({ path: `snes/images/p${i}.png`, next: Buffer.from('x'), expectSha: 'a'.repeat(64) }))
    expect(await applyPictureResize(drive, { label: 'EASYROMS', title: 't', edits })).toEqual({ status: 'failed', reason: 'other' })
    const listEdit = [{ path: 'snes/gamelist.xml', next: Buffer.from('x'), expectSha: 'a'.repeat(64) }]
    expect(await applyPictureResize(drive, { label: 'EASYROMS', title: 't', edits: listEdit })).toEqual({ status: 'failed', reason: 'other' })
  })

  it('a copy of another type is refused, so the file keeps its type', async () => {
    await console_('snes', [{ file: 'A.sfc', name: 'A', image: './images/a.png' }], { 'images/a.png': png(1200, 600) })
    const plan = await scan(480)
    const wrongType: PictureCodec = { ...codec, resize: (_b, _h: PictureHeader, to) => jpeg(to.width, to.height) }
    const prep = await prepareShrink(drive, plan, wrongType)
    expect(prep.ok && prep.edits.length).toBe(0)
    expect(prep.ok && prep.skipped[0]?.reason).toMatch(/could not be made/)
  })

  it('a copy that would take more space is left alone and listed, so the card never gets fuller', async () => {
    await console_('snes', [{ file: 'A.sfc', name: 'A', image: './images/a.png' }], { 'images/a.png': png(1200, 600) })
    const plan = await scan(480)
    expect(plan.batch).toHaveLength(1)
    const fatter: PictureCodec = { ...codec, resize: (_b, _h, to) => png(to.width, to.height, { tail: 'x'.repeat(20_000) }) }
    const again = await scan(480, fatter)
    expect(again.batch).toHaveLength(0)
    expect(again.counts.bigger).toBe(1)
    expect(again.rows.find((r) => r.path === 'snes/images/a.png')?.state).toBe('bigger')
    const prep = await prepareShrink(drive, plan, fatter)
    expect(prep.ok && prep.edits.length).toBe(0)
    expect(prep.ok && prep.skipped[0]?.reason).toMatch(/more space/)
  })

  it('a copy that still carries a rotation mark is refused', async () => {
    await console_('snes', [{ file: 'A.sfc', name: 'A', image: './images/a.png' }], { 'images/a.png': png(1200, 600) })
    const plan = await scan(480)
    const turnedAgain: PictureCodec = { ...codec, resize: (_b, _h, to) => png(to.width, to.height, { orientation: 6, tail: 'small' }) }
    const prep = await prepareShrink(drive, plan, turnedAgain)
    expect(prep.ok && prep.skipped[0]?.reason).toMatch(/rotation mark/)
  })

  it('changes nothing for a card that has two games partitions', async () => {
    drive = { ...drive, partitions: [...drive.partitions, { label: 'EEROMS', filesystem: 'exFAT', size: 1, mountPath: join(root, 'other') }] }
    const r = await planShrink(drive, 480, codec)
    expect(r.ok).toBe(false)
  })

  it('keeps the first original in History for the file it changed (the undo copy survives)', async () => {
    await console_('snes', [{ file: 'A.sfc', name: 'A', image: './images/a.png' }], { 'images/a.png': png(1200, 600) })
    const plan = await scan(480)
    const prep = await prepareShrink(drive, plan, codec)
    if (!prep.ok) throw new Error('prep')
    const out = await writeShrink(drive, plan, prep, 'x')
    expect(out.status).toBe('done')
    const names = await readdir(join(games, '.rk3326-studio'))
    expect(names.length).toBeGreaterThan(0)
  })
})

// Symbolic links are not used on every system; this checks the refusal when one can be made.
describe('links', () => {
  it.skipIf(process.platform === 'win32')('never follows a link to a picture elsewhere on the card', async () => {
    await console_('snes', [{ file: 'A.sfc', name: 'A', image: './images/link.png' }], {})
    await mkdir(join(games, 'elsewhere'), { recursive: true })
    await writeFile(join(games, 'elsewhere', 'real.png'), png(1200, 600))
    await symlink(join(games, 'elsewhere', 'real.png'), join(games, 'snes', 'images', 'link.png'))
    const plan = await scan(480)
    expect(plan.rows.find((r) => r.path === 'snes/images/link.png')?.state).toBe('not-a-file')
    expect(plan.batch).toHaveLength(0)
  })
})
