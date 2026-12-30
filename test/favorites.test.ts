import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { undoChange } from '../src/core/changes'
import { applyFavoritesChange, favoritesView, previewFavorites } from '../src/core/favorites'
import type { Drive } from '../src/core/types'

let root: string
let games: string
let vault: string
let drive: Drive

const NES_LIST =
  '<?xml version="1.0"?>\r\n<gameList>\r\n' +
  '\t<game>\r\n\t\t<path>./A.nes</path>\r\n\t\t<name>Alpha</name>\r\n\t\t<favorite>true</favorite>\r\n\t</game>\r\n' +
  '\t<game>\r\n\t\t<path>./B.nes</path>\r\n\t\t<favorite>true</favorite>\r\n\t</game>\r\n' +
  '\t<game>\r\n\t\t<path>./C.nes</path>\r\n\t\t<favorite>false</favorite>\r\n\t</game>\r\n' +
  '\t<game>\r\n\t\t<path>./Gone.nes</path>\r\n\t\t<favorite>true</favorite>\r\n\t</game>\r\n' +
  '</gameList>\r\n'

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-favorites-'))
  games = join(root, 'EASYROMS')
  vault = join(root, 'vault')
  await mkdir(join(games, 'nes'), { recursive: true })
  await mkdir(join(games, 'snes'), { recursive: true })
  drive = {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
  }
  for (const f of ['nes/A.nes', 'nes/B.nes', 'nes/C.nes', 'snes/D.sfc']) await writeFile(join(games, f), Buffer.alloc(3000, 9))
  await writeFile(join(games, 'nes/gamelist.xml'), NES_LIST)
  await writeFile(
    join(games, 'snes/gamelist.xml'),
    '<gameList><game><path>./D.sfc</path><favorite>true</favorite></game></gameList>'
  )
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function bytesOf(path: string): Promise<Buffer> {
  return readFile(join(games, path))
}

describe('favorites view', () => {
  it('lists every favorite across consoles, and flags missing game files', async () => {
    const view = await favoritesView(drive, vault)
    expect(view.rows.map((r) => r.id).sort()).toEqual(['nes/A.nes', 'nes/B.nes', 'nes/Gone.nes', 'snes/D.sfc'])
    expect(view.rows.find((r) => r.id === 'nes/Gone.nes')?.fileMissing).toBe(true)
    expect(view.rows.find((r) => r.id === 'nes/A.nes')?.fileMissing).toBe(false)
    expect(view.damaged).toEqual([])
    expect(view.cameBack).toEqual([])
  })

  it('leaves the card unchanged by looking at it', async () => {
    const before = await bytesOf('nes/gamelist.xml')
    await favoritesView(drive, vault)
    await previewFavorites(drive, { unticked: ['nes/A.nes'], tidy: true })
    expect((await bytesOf('nes/gamelist.xml')).equals(before)).toBe(true)
  })

  it('reports a damaged gamelist.xml and leaves it unchanged', async () => {
    const broken = '<gameList>\r\n<game><path>./A.nes</path><favorite>true</favorite>\r\n</gameList>\r\n'
    await writeFile(join(games, 'nes/gamelist.xml'), broken)
    const view = await favoritesView(drive, vault)
    expect(view.damaged.map((d) => d.console)).toEqual(['nes'])
    expect(view.rows.map((r) => r.id)).toEqual(['snes/D.sfc'])

    const version = view.version
    const outcome = await applyFavoritesChange(drive, { unticked: ['snes/D.sfc'], tidy: true, version }, vault)
    expect(outcome.status).toBe('done')
    expect((await readFile(join(games, 'nes/gamelist.xml'))).toString('utf8')).toBe(broken)
  })

  it('handles 10,000 games without trouble', async () => {
    const lines = ['<gameList>']
    for (let i = 0; i < 10_000; i++) lines.push(`<game><path>./g${i}.nes</path><favorite>${i % 2 === 0 ? 'true' : 'false'}</favorite></game>`)
    lines.push('</gameList>')
    await writeFile(join(games, 'nes/gamelist.xml'), lines.join('\n'))
    const view = await favoritesView(drive, vault)
    expect(view.rows.length).toBe(5001) // 5,000 generated here, plus the SNES favorite from setup
  })
})

describe('clearing favorites', () => {
  it('clears every chosen favorite, leaves no favorite behind, and undo restores identical files', async () => {
    const before = await bytesOf('nes/gamelist.xml')
    const beforeSnes = await bytesOf('snes/gamelist.xml')
    const view = await favoritesView(drive, vault)
    const outcome = await applyFavoritesChange(drive, { unticked: view.rows.map((r) => r.id), tidy: false, version: view.version }, vault)
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return

    const nes = (await bytesOf('nes/gamelist.xml')).toString('utf8')
    expect(nes).not.toContain('<favorite>true</favorite>')
    expect(nes).toContain('<favorite>false</favorite>')
    expect(nes.match(/<game>/g)?.length).toBe(4)
    expect(nes.startsWith('<?xml version="1.0"?>\r\n<gameList>\r\n')).toBe(true)
    expect((await favoritesView(drive, vault)).rows).toEqual([])

    expect((await undoChange(drive, outcome.changeId)).status).toBe('done')
    expect((await bytesOf('nes/gamelist.xml')).equals(before)).toBe(true)
    expect((await bytesOf('snes/gamelist.xml')).equals(beforeSnes)).toBe(true)
    expect((await favoritesView(drive, vault)).rows.length).toBe(4)
  })

  it('never changes a game file', async () => {
    const game = await bytesOf('nes/A.nes')
    const view = await favoritesView(drive, vault)
    await applyFavoritesChange(drive, { unticked: ['nes/A.nes'], tidy: true, version: view.version }, vault)
    expect((await bytesOf('nes/A.nes')).equals(game)).toBe(true)
  })

  it('refuses when the card has changed since the preview', async () => {
    const view = await favoritesView(drive, vault)
    await writeFile(join(games, 'snes/gamelist.xml'), '<gameList><game><path>./D.sfc</path><favorite>false</favorite></game></gameList>')
    const outcome = await applyFavoritesChange(drive, { unticked: ['nes/A.nes'], tidy: false, version: view.version }, vault)
    expect(outcome.status).toBe('changed')
  })

  it('does nothing when nothing is chosen', async () => {
    const view = await favoritesView(drive, vault)
    const outcome = await applyFavoritesChange(drive, { unticked: [], tidy: false, version: view.version }, vault)
    expect(outcome.status).toBe('nothing')
  })
})

describe('repeated entries', () => {
  const TWICE = [
    '<gameList>',
    '\t<game><path>./A.nes</path><favorite>true</favorite></game>',
    '\t<game>',
    '\t\t<path>./A.nes</path>',
    '\t\t<name>Alpha</name>',
    '\t\t<desc>The full write-up.</desc>',
    '\t\t<favorite>true</favorite>',
    '\t</game>',
    '</gameList>',
    ''
  ].join('\n')

  it('shows a game listed twice once, and keeps the entry with more details', async () => {
    await writeFile(join(games, 'nes/gamelist.xml'), TWICE)
    const view = await favoritesView(drive, vault)
    expect(view.rows.find((r) => r.id === 'nes/A.nes')?.copies).toBe(2)

    const outcome = await applyFavoritesChange(drive, { unticked: [], tidy: true, version: view.version }, vault)
    expect(outcome.status).toBe('done')
    const text = (await bytesOf('nes/gamelist.xml')).toString('utf8')
    expect(text.match(/<path>\.\/A\.nes<\/path>/g)?.length).toBe(1)
    expect(text).toContain('<desc>The full write-up.</desc>')
    expect(text).toContain('<favorite>true</favorite>')
    expect((await bytesOf('nes/A.nes')).length).toBe(3000)
  })

  it('keeps the richer entry even when the thin one came first, and undo restores both', async () => {
    const before = await bytesOf('nes/gamelist.xml')
    await writeFile(join(games, 'nes/gamelist.xml'), TWICE)
    const withBytes = await bytesOf('nes/gamelist.xml')
    const view = await favoritesView(drive, vault)
    const preview = await previewFavorites(drive, { unticked: [], tidy: true })
    expect(preview.removed).toBe(1)
    const outcome = await applyFavoritesChange(drive, { unticked: [], tidy: true, version: view.version }, vault)
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect((await undoChange(drive, outcome.changeId)).status).toBe('done')
    expect((await bytesOf('nes/gamelist.xml')).equals(withBytes)).toBe(true)
    expect(before.equals(withBytes)).toBe(false)
  })
})

describe('came back', () => {
  it('reports a cleared favorite that is a favorite again, but not after its change is undone', async () => {
    const view = await favoritesView(drive, vault)
    const outcome = await applyFavoritesChange(drive, { unticked: ['nes/A.nes'], tidy: false, version: view.version }, vault)
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return
    expect((await favoritesView(drive, vault)).cameBack).toEqual([])

    // The menu writes the favorite back, as it does from its own recovery copy.
    const text = (await bytesOf('nes/gamelist.xml')).toString('utf8')
    await writeFile(join(games, 'nes/gamelist.xml'), text.replace('<favorite>false</favorite>', '<favorite>true</favorite>'))
    const back = await favoritesView(drive, vault)
    expect(back.cameBack.map((c) => c.id)).toEqual(['nes/A.nes'])

    expect((await undoChange(drive, outcome.changeId)).status).toBe('done')
    expect((await favoritesView(drive, vault)).cameBack).toEqual([])
  })
})

describe('the clear record is never written over when it is damaged', () => {
  it('a damaged record of earlier clears is set aside with its bytes before the next clear writes', async () => {
    const view = await favoritesView(drive, vault)
    expect(view.rows.length).toBeGreaterThanOrEqual(2)
    const first = await applyFavoritesChange(drive, { unticked: [view.rows[0]!.id], tidy: false, version: view.version }, vault)
    expect(first.status).toBe('done')

    const dir = join(vault, 'favorites-memory')
    const [file] = await readdir(dir)
    const damaged = '{"events": [ {"changeId": "earlier"'
    await writeFile(join(dir, file!), damaged, 'utf8')

    const view2 = await favoritesView(drive, vault)
    const second = await applyFavoritesChange(drive, { unticked: [view2.rows[0]!.id], tidy: false, version: view2.version }, vault)
    expect(second.status).toBe('done')

    const aside = (await readdir(dir)).filter((n) => n !== file)
    expect(aside).toHaveLength(1)
    expect(await readFile(join(dir, aside[0]!), 'utf8')).toBe(damaged)
  })
})
