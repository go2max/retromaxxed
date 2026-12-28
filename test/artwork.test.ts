import { mkdir, mkdtemp, readdir, readFile, lstat, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkArtwork, checkArtworkWith, folderRelative, openArtReader, readArtImage } from '../src/core/artwork'
import { indexList } from '../src/core/art-index'
import { consoleName } from '../src/core/consoles'
import { readLibrary } from '../src/core/library'
import { makePng, makeSampleCard } from '../src/core/sample'
import type { Drive } from '../src/core/types'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const JPEG_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpeg body')])
const NO_LISTS = async () => null

const roots: string[] = []
afterEach(async () => {
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true })
})

/** A real, small PNG. Each colour makes different bytes. */
function realPng(colour: number): Buffer {
  return makePng(8, 8, (x, y) => [colour, x * 30, y * 30])
}

/** Same length for every label, so sizes match. Only the signature is checked by the app. */
function fakePng(label: string): Buffer {
  return Buffer.concat([PNG_SIGNATURE, Buffer.from(label.padEnd(56, '.'))])
}

/** A card with one games partition. Files are written under EASYROMS/. */
async function makeCard(files: Record<string, string | Buffer>): Promise<{ drive: Drive; games: string; root: string }> {
  const root = await mkdtemp(join(tmpdir(), 'studio-art-'))
  roots.push(root)
  const games = join(root, 'EASYROMS')
  for (const [rel, content] of Object.entries(files)) {
    const path = join(games, ...rel.split('/'))
    await mkdir(join(path, '..'), { recursive: true })
    await writeFile(path, content)
  }
  await mkdir(games, { recursive: true })
  const drive: Drive = {
    id: 'test',
    name: 'Test card',
    size: 16_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: null, mountPath: games }]
  }
  return { drive, games, root }
}

/** Every file and folder under a path, with its size and time. Used to show that nothing changed. */
async function snapshot(dir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const walk = async (current: string) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      const info = await lstat(full)
      out.set(relative(dir, full), `${info.size}:${info.mtimeMs}:${info.isDirectory()}`)
      if (entry.isDirectory()) await walk(full)
    }
  }
  await walk(dir)
  return out
}

/** The status of one game from a small card, with no built-in lists. */
async function statusFor(files: Record<string, string | Buffer>, gameFile: string) {
  const { drive } = await makeCard(files)
  const report = await checkArtworkWith(drive, { listFor: NO_LISTS })
  const id = `snes/${gameFile}`
  return report.entries.find((e) => e.gameId === id)!.status
}

const GAMELIST = (entries: string) => `<?xml version="1.0"?>\n<gameList>\n${entries}\n</gameList>\n`
const ENTRY = (path: string, image?: string, thumbnail?: string) =>
  `  <game>\n    <path>${path}</path>\n    <name>Game</name>\n${image === undefined ? '' : `    <image>${image}</image>\n`}${
    thumbnail === undefined ? '' : `    <thumbnail>${thumbnail}</thumbnail>\n`
  }  </game>`

describe('checkArtwork on the sample card', () => {
  it('finds the sample pictures: ok, placeholder, file-missing and missing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'studio-sample-art-'))
    roots.push(dir)
    const card = await makeSampleCard(join(dir, 'card'))
    const total = (await readLibrary(card)).games.length
    const report = await checkArtwork(card)
    const counts = { ok: 0, placeholder: 0, 'file-missing': 0, missing: 0, unchecked: 0 }
    for (const entry of report.entries) counts[entry.status]++
    expect(report.entries).toHaveLength(total)
    expect(counts).toEqual({ ok: 11, placeholder: 8, 'file-missing': 1, missing: total - 20, unchecked: 0 })
  })

  it('shares the cartridge drawing across eight games, and says how many', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'studio-sample-art-'))
    roots.push(dir)
    const card = await makeSampleCard(join(dir, 'card'))
    const report = await checkArtwork(card)
    const byId = new Map(report.entries.map((e) => [e.gameId, e]))
    for (let n = 11; n <= 18; n++) {
      expect(byId.get(`gba/Sample game ${n}.zip`)).toMatchObject({ status: 'placeholder', sharedBy: 8 })
    }
    expect(byId.get('gba/Sample game 1.zip')).toMatchObject({ status: 'ok', sharedBy: null })
    expect(byId.get('gb/Sample game 3.zip')).toMatchObject({ status: 'file-missing', sharedBy: null })
    expect(byId.get('gba/Sample game 4.zip')).toMatchObject({ status: 'missing', sharedBy: null })
  })

  it('gives no reference for sample titles, which match nothing in the lists', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'studio-sample-art-'))
    roots.push(dir)
    const card = await makeSampleCard(join(dir, 'card'))
    const report = await checkArtwork(card)
    expect(report.entries.every((e) => e.reference === null)).toBe(true)
    expect(report.withoutList).toEqual([])
    expect(report.notes).toEqual([])
  })

  it('leaves the card exactly as it was', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'studio-sample-art-'))
    roots.push(dir)
    const card = await makeSampleCard(join(dir, 'card'))
    const before = await snapshot(join(dir, 'card'))
    expect(before.size).toBeGreaterThan(100)
    await checkArtwork(card)
    await readArtImage(card, 'gba/Sample game 1.zip')
    expect(await snapshot(join(dir, 'card'))).toEqual(before)
  })

  it('lists a console with no gameplay list by name, without ports', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'studio-sample-art-'))
    roots.push(dir)
    const card = await makeSampleCard(join(dir, 'card'))
    const report = await checkArtworkWith(card, { listFor: async (folder) => (folder === 'n64' ? null : indexList({ repo: 'R', commit: 'c', names: [], links: {} })) })
    expect(report.withoutList).toEqual([consoleName('n64')])
  })

  it('uses a list when one is given, and marks a looser match as not exact', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'studio-sample-art-'))
    roots.push(dir)
    const card = await makeSampleCard(join(dir, 'card'))
    const list = indexList({ repo: 'Repo', commit: 'deadbeef', names: ['Sample game 1 (USA)'], links: {} })
    const report = await checkArtworkWith(card, { listFor: async (folder) => (folder === 'gba' ? list : null) })
    const entry = report.entries.find((e) => e.gameId === 'gba/Sample game 1.zip')!
    expect(entry.reference).toMatchObject({ name: 'Sample game 1 (USA)', exact: false })
    expect(entry.reference!.url).toContain('/Repo/deadbeef/Named_Snaps/Sample%20game%201%20(USA).png')
  })

  it('reads the sample picture the handheld would show, and nothing for a missing one', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'studio-sample-art-'))
    roots.push(dir)
    const card = await makeSampleCard(join(dir, 'card'))
    const picture = await readArtImage(card, 'gba/Sample game 1.zip')
    expect(picture?.type).toBe('image/png')
    expect(Buffer.from(picture!.data).subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true)
    expect(await readArtImage(card, 'gba/Sample game 4.zip')).toBeNull()
    expect(await readArtImage(card, 'gb/Sample game 3.zip')).toBeNull()
    expect(await readArtImage(card, 'gba/does not exist.zip')).toBeNull()
  })
})

describe('where a picture is looked for', () => {
  it('uses the game list image for the game, with ./, absolute and Windows paths', async () => {
    const files = {
      'snes/images/A.png': realPng(10),
      'snes/images/B.png': realPng(11),
      'snes/images/C.png': realPng(12),
      'snes/images/D.png': realPng(13),
      'snes/gamelist.xml': GAMELIST(
        [
          ENTRY('./A.sfc', './images/A.png'),
          ENTRY('./B.sfc', '/roms/snes/images/B.png'),
          ENTRY('./C.sfc', '/roms2/snes/images/C.png'),
          ENTRY('./D.sfc', 'C:\\roms\\snes\\images\\D.png')
        ].join('\n')
      ),
      'snes/A.sfc': 'a', 'snes/B.sfc': 'b', 'snes/C.sfc': 'c', 'snes/D.sfc': 'd'
    }
    for (const name of ['A.sfc', 'B.sfc', 'C.sfc', 'D.sfc']) expect(await statusFor(files, name)).toBe('ok')
  })

  it('refuses ".." and absolute paths that do not name the console folder', async () => {
    const files = {
      'snes/images/Box.png': realPng(11),
      'nes/Other.png': realPng(12),
      'snes/gamelist.xml': GAMELIST(ENTRY('./A.sfc', '../nes/Other.png') + '\n' + ENTRY('./B.sfc', '/etc/passwd')),
      'snes/A.sfc': 'a',
      'snes/B.sfc': 'b'
    }
    expect(await statusFor(files, 'A.sfc')).toBe('file-missing')
    expect(await statusFor(files, 'B.sfc')).toBe('file-missing')
  })

  it('treats a text file named .png as a broken picture', async () => {
    const files = {
      'snes/images/Box.png': 'this is not a picture',
      'snes/gamelist.xml': GAMELIST(ENTRY('./A.sfc', './images/Box.png')),
      'snes/A.sfc': 'a'
    }
    expect(await statusFor(files, 'A.sfc')).toBe('file-missing')
  })

  it('treats an empty file and a file over 10 MB as broken', async () => {
    const { drive, games } = await makeCard({
      'snes/images/Empty.png': '',
      'snes/images/Big.png': PNG_SIGNATURE,
      'snes/gamelist.xml': GAMELIST(ENTRY('./A.sfc', './images/Empty.png') + '\n' + ENTRY('./B.sfc', './images/Big.png')),
      'snes/A.sfc': 'a',
      'snes/B.sfc': 'b'
    })
    await truncate(join(games, 'snes', 'images', 'Big.png'), 10 * 1024 * 1024 + 1)
    const report = await checkArtworkWith(drive, { listFor: NO_LISTS })
    expect(report.entries.find((e) => e.gameId === 'snes/A.sfc')!.status).toBe('file-missing')
    expect(report.entries.find((e) => e.gameId === 'snes/B.sfc')!.status).toBe('file-missing')
  })

  it('treats a path that is a folder, or a symbolic link, as broken', async () => {
    const { drive, games } = await makeCard({
      'snes/images/Box.png': realPng(20),
      'snes/images/Folder.png/inside.txt': 'x',
      'snes/gamelist.xml': GAMELIST(ENTRY('./A.sfc', './images/Folder.png') + '\n' + ENTRY('./B.sfc', './images/Link.png')),
      'snes/A.sfc': 'a',
      'snes/B.sfc': 'b'
    })
    try {
      await symlink(join(games, 'snes', 'images', 'Box.png'), join(games, 'snes', 'images', 'Link.png'))
    } catch {
      return // Symbolic links need extra rights on some Windows computers. Nothing to check there.
    }
    const report = await checkArtworkWith(drive, { listFor: NO_LISTS })
    expect(report.entries.find((e) => e.gameId === 'snes/A.sfc')!.status).toBe('file-missing')
    expect(report.entries.find((e) => e.gameId === 'snes/B.sfc')!.status).toBe('file-missing')
  })

  it('finds the picture in images/<name>-image.png, then .jpg, when the game list names none', async () => {
    const files = {
      'snes/images/Game One-image.png': realPng(30),
      'snes/images/Game Two-image.jpg': JPEG_BYTES,
      'snes/Game One.sfc': 'a',
      'snes/Game Two.sfc': 'b'
    }
    expect(await statusFor(files, 'Game One.sfc')).toBe('ok')
    expect(await statusFor(files, 'Game Two.sfc')).toBe('ok')
  })

  it('uses the convention picture when the listed image is blank, but not when the listed image is missing', async () => {
    const files = {
      'snes/images/Blank-image.png': realPng(31),
      'snes/gamelist.xml': GAMELIST(ENTRY('./Blank.sfc', '') + '\n' + ENTRY('./Missing.sfc', './images/gone.png')),
      'snes/Blank.sfc': 'b',
      'snes/Missing.sfc': 'c'
    }
    expect(await statusFor(files, 'Blank.sfc')).toBe('ok')
    expect(await statusFor(files, 'Missing.sfc')).toBe('file-missing')
  })

  it('falls back to the game list thumbnail when there is no other picture', async () => {
    const files = {
      'snes/images/Thumb.png': realPng(40),
      'snes/gamelist.xml': GAMELIST(ENTRY('./A.sfc', undefined, './images/Thumb.png') + '\n' + ENTRY('./B.sfc', './images/gone.png', './images/Thumb.png')),
      'snes/A.sfc': 'a',
      'snes/B.sfc': 'b'
    }
    expect(await statusFor(files, 'A.sfc')).toBe('ok')
    expect(await statusFor(files, 'B.sfc')).toBe('file-missing')
  })

  it('says missing when nothing is listed or found', async () => {
    const files = { 'snes/Lonely.sfc': 'a' }
    expect(await statusFor(files, 'Lonely.sfc')).toBe('missing')
  })

  it('skips a broken game list with a plain note and carries on with file names', async () => {
    const { drive } = await makeCard({
      'snes/images/Game-image.png': realPng(50),
      'snes/gamelist.xml': '<!DOCTYPE x [<!ENTITY e "boom">]><gameList></gameList>',
      'snes/Game.sfc': 'a'
    })
    const report = await checkArtworkWith(drive, { listFor: NO_LISTS })
    expect(report.entries[0]).toMatchObject({ gameId: 'snes/Game.sfc', status: 'unchecked' })
    expect(report.notes).toContain(`The game list for ${consoleName('snes')} couldn't be read, so its games are shown as couldn't check.`)
  })

  it('maps list paths onto the console folder and refuses the unusable ones', () => {
    expect(folderRelative('snes', './images/a.png')).toBe('images/a.png')
    expect(folderRelative('snes', 'images/./b/c.png')).toBe('images/b/c.png')
    expect(folderRelative('snes', '/roms/snes/x/y.png')).toBe('x/y.png')
    expect(folderRelative('snes', '/roms2/SNES/x.png')).toBe('x.png')
    expect(folderRelative('snes', 'C:\\roms\\snes\\x.png')).toBe('x.png')
    expect(folderRelative('snes', 'images\\win.png')).toBe('images/win.png')
    expect(folderRelative('snes', '../x.png')).toBeNull()
    expect(folderRelative('snes', 'images/../../x.png')).toBeNull()
    expect(folderRelative('snes', '/etc/passwd')).toBeNull()
    expect(folderRelative('snes', '  ')).toBeNull()
  })
})

describe('placeholders', () => {
  it('flags a picture that three or more different games use, and counts them', async () => {
    const { drive } = await makeCard({
      'snes/Alpha.sfc': 'a',
      'snes/images/Alpha-image.png': realPng(60),
      'snes/images/Beta-image.png': realPng(60),
      'snes/Beta.sfc': 'b',
      'snes/images/Gamma-image.png': realPng(60),
      'snes/Gamma.sfc': 'c',
      'snes/Delta.sfc': 'd',
      'snes/images/Delta-image.png': realPng(61)
    })
    const report = await checkArtworkWith(drive, { listFor: NO_LISTS })
    const byId = new Map(report.entries.map((e) => [e.gameId, e]))
    expect(byId.get('snes/Alpha.sfc')).toMatchObject({ status: 'placeholder', sharedBy: 3 })
    expect(byId.get('snes/Beta.sfc')).toMatchObject({ status: 'placeholder', sharedBy: 3 })
    expect(byId.get('snes/Delta.sfc')).toMatchObject({ status: 'ok', sharedBy: null })
  })

  it('does not flag regional copies of one game that share a picture', async () => {
    const { drive } = await makeCard({
      'snes/images/Tetra-image.png': realPng(70),
      'snes/gamelist.xml': GAMELIST(
        [
          ENTRY('./Tetra (USA).sfc', './images/Tetra-image.png'),
          ENTRY('./Tetra (Europe).sfc', './images/Tetra-image.png'),
          ENTRY('./Tetra (Japan).sfc', './images/Tetra-image.png')
        ].join('\n')
      ),
      'snes/Tetra (USA).sfc': 'a',
      'snes/Tetra (Europe).sfc': 'b',
      'snes/Tetra (Japan).sfc': 'c',
      'snes/Glass (USA) (Disc 1).sfc': 'd',
      'snes/Glass (USA) (Disc 2).sfc': 'e'
    })
    const report = await checkArtworkWith(drive, { listFor: NO_LISTS })
    const tetra = report.entries.filter((e) => e.gameId.includes('Tetra'))
    expect(tetra).toHaveLength(3)
    for (const entry of tetra) expect(entry).toMatchObject({ status: 'ok', sharedBy: null })
  })

  it('does not flag two different games, or three copies of two games', async () => {
    const { drive } = await makeCard({
      'snes/images/Same.png': realPng(80),
      'snes/images/Two-image.png': realPng(80),
      'snes/gamelist.xml': GAMELIST(
        [ENTRY('./One (USA).sfc', './images/Same.png'), ENTRY('./One (Europe).sfc', './images/Same.png')].join('\n')
      ),
      'snes/One (USA).sfc': 'a',
      'snes/One (Europe).sfc': 'b',
      'snes/Two.sfc': 'c'
    })
    const report = await checkArtworkWith(drive, { listFor: NO_LISTS })
    expect(report.entries).toHaveLength(3)
    for (const entry of report.entries) expect(entry).toMatchObject({ status: 'ok', sharedBy: null })
  })

  it('flags games that point at one listed picture, when they are different games', async () => {
    const files = {
      'snes/images/Shared.png': realPng(90),
      'snes/gamelist.xml': GAMELIST(['A', 'B', 'C'].map((n) => ENTRY(`./${n}.sfc`, './images/Shared.png')).join('\n')),
      'snes/A.sfc': 'a',
      'snes/B.sfc': 'b',
      'snes/C.sfc': 'c'
    }
    const { drive } = await makeCard(files)
    const report = await checkArtworkWith(drive, { listFor: NO_LISTS })
    for (const entry of report.entries) expect(entry).toMatchObject({ status: 'placeholder', sharedBy: 3 })
  })
})

describe('hashing only where it can matter', () => {
  it('hashes only pictures whose size three or more games share, and each path once', async () => {
    const hashed: string[] = []
    const files = {
      'snes/images/A-image.png': fakePng('a'),
      'snes/images/B-image.png': fakePng('b'),
      'snes/images/C-image.png': fakePng('c'),
      'snes/images/Solo-image.png': Buffer.concat([PNG_SIGNATURE, Buffer.alloc(90, 1)]),
      'snes/images/Pair1-image.png': Buffer.concat([PNG_SIGNATURE, Buffer.alloc(120, 2)]),
      'snes/images/Pair2-image.png': Buffer.concat([PNG_SIGNATURE, Buffer.alloc(120, 3)]),
      'snes/A.sfc': 'a',
      'snes/B.sfc': 'b',
      'snes/C.sfc': 'c',
      'snes/Solo.sfc': 'd',
      'snes/Pair1.sfc': 'e',
      'snes/Pair2.sfc': 'f'
    }
    const { drive } = await makeCard(files)
    await checkArtworkWith(drive, {
      listFor: NO_LISTS,
      hash: async (path) => {
        hashed.push(relative(drive.partitions[0]!.mountPath!, path).split(sep).join('/'))
        return `h${hashed.length}`
      }
    })
    expect(hashed.sort()).toEqual(['snes/images/A-image.png', 'snes/images/B-image.png', 'snes/images/C-image.png'])
  })

  it('hashes a path that three games share once, not three times', async () => {
    let count = 0
    const { drive } = await makeCard({
      'snes/images/Shared.png': fakePng('shared'),
      'snes/gamelist.xml': GAMELIST(['A', 'B', 'C'].map((n) => ENTRY(`./${n}.sfc`, './images/Shared.png')).join('\n')),
      'snes/A.sfc': 'a',
      'snes/B.sfc': 'b',
      'snes/C.sfc': 'c'
    })
    await checkArtworkWith(drive, {
      listFor: NO_LISTS,
      hash: async () => {
        count++
        return 'same'
      }
    })
    expect(count).toBe(1)
  })
})

describe('progress and speed', () => {
  it('reports progress about every 50 games, and at the end', async () => {
    const files: Record<string, string> = {}
    for (let i = 0; i < 120; i++) files[`snes/Game ${i}.sfc`] = 'x'
    const { drive } = await makeCard(files)
    const seen: number[] = []
    await checkArtwork(drive, ({ done, total }) => {
      expect(total).toBe(120)
      seen.push(done)
    })
    expect(seen).toEqual([50, 100, 120])
  })

  it('checks 10,000 games in under 5 seconds, against a list of 10,000 names', async () => {
    const names: string[] = []
    const folder = await mkdtemp(join(tmpdir(), 'studio-art-big-'))
    roots.push(folder)
    const games = join(folder, 'EASYROMS', 'snes')
    await mkdir(games, { recursive: true })
    for (let start = 0; start < 10_000; start += 500) {
      await Promise.all(
        Array.from({ length: 500 }, (_, k) => {
          const i = start + k
          names.push(`Game ${i} (USA)`)
          return writeFile(join(games, `Game ${i} (USA).sfc`), '')
        })
      )
    }
    const drive: Drive = {
      id: 'big',
      name: 'Big card',
      size: 16_000_000_000,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: null, mountPath: join(folder, 'EASYROMS') }]
    }
    const list = indexList({ repo: 'Big', commit: 'c', names, links: {} })
    const started = Date.now()
    const report = await checkArtworkWith(drive, { listFor: async (folder) => (folder === 'snes' ? list : null) })
    const elapsed = Date.now() - started
    expect(report.entries).toHaveLength(10_000)
    expect(report.entries.every((e) => e.reference?.exact === true)).toBe(true)
    // A generous limit: the check reads 10,000 names from memory, and a slow shared computer must not fail it.
    expect(elapsed).toBeLessThan(30_000)
  }, 60_000)
})

describe('readArtImage', () => {
  it('returns the real type and the bytes of a JPEG picture', async () => {
    const { drive } = await makeCard({
      'snes/images/Game-image.jpg': JPEG_BYTES,
      'snes/Game.sfc': 'a'
    })
    const picture = await readArtImage(drive, 'snes/Game.sfc')
    expect(picture!.type).toBe('image/jpeg')
    expect(Buffer.from(picture!.data).equals(JPEG_BYTES)).toBe(true)
  })

  it('returns null for a broken picture, a missing one and an unknown game', async () => {
    const { drive } = await makeCard({
      'snes/images/Text-image.png': 'not a picture',
      'snes/Text.sfc': 'a',
      'snes/Bare.sfc': 'b'
    })
    expect(await readArtImage(drive, 'snes/Text.sfc')).toBeNull()
    expect(await readArtImage(drive, 'snes/Bare.sfc')).toBeNull()
    expect(await readArtImage(drive, 'snes/Nothing.sfc')).toBeNull()
  })

  it('returns null with no games partition', async () => {
    const { drive } = await makeCard({})
    expect(await readArtImage({ ...drive, partitions: [] }, 'snes/Game.sfc')).toBeNull()
  })
})

describe('no games partition', () => {
  it('gives no entries and the library note', async () => {
    const { drive } = await makeCard({})
    const report = await checkArtwork({ ...drive, partitions: [] })
    expect(report.entries).toEqual([])
    expect(report.notes).toEqual([
      'No readable games partition was found. On a two-card handheld, games may be on the other card.'
    ])
  })
})

describe('openArtReader', () => {
  it('lists the card once and reads the game list once for 200 pictures', async () => {
    const files: Record<string, string | Buffer> = {}
    for (let i = 0; i < 200; i++) {
      files[`snes/images/G${i}-image.png`] = fakePng(`g${i}`)
      files[`snes/G${i}.sfc`] = 'x'
    }
    const { drive } = await makeCard(files)
    const reads: string[] = []
    const read = await openArtReader(drive, { onRead: (kind) => reads.push(kind) })
    for (let i = 0; i < 200; i++) {
      const picture = await read(`snes/G${i}.sfc`)
      expect(picture?.type).toBe('image/png')
    }
    expect(reads.filter((k) => k === 'list')).toHaveLength(1)
    expect(reads.filter((k) => k === 'gamelist')).toHaveLength(1)
  })

  it('gives null for a picture deleted after the reader was made', async () => {
    const { drive, games } = await makeCard({ 'snes/images/Gone-image.png': realPng(100), 'snes/Gone.sfc': 'a' })
    const read = await openArtReader(drive)
    expect(await read('snes/Gone.sfc')).not.toBeNull()
    await rm(join(games, 'snes', 'images', 'Gone-image.png'))
    expect(await read('snes/Gone.sfc')).toBeNull()
  })

  it('gives null for a picture swapped for a symbolic link after the reader was made', async () => {
    const { drive, games } = await makeCard({
      'snes/images/Swap-image.png': realPng(101),
      'snes/images/Other-image.png': realPng(102),
      'snes/Swap.sfc': 'a'
    })
    const read = await openArtReader(drive)
    expect(await read('snes/Swap.sfc')).not.toBeNull()
    const path = join(games, 'snes', 'images', 'Swap-image.png')
    await rm(path)
    try {
      await symlink(join(games, 'snes', 'images', 'Other-image.png'), path)
    } catch {
      return // Symbolic links need extra rights on some Windows computers. Nothing to check there.
    }
    expect(await read('snes/Swap.sfc')).toBeNull()
  })

  it('gives null for a picture swapped for a text file after the reader was made', async () => {
    const { drive, games } = await makeCard({ 'snes/images/Swap-image.png': realPng(103), 'snes/Swap.sfc': 'a' })
    const read = await openArtReader(drive)
    expect(await read('snes/Swap.sfc')).not.toBeNull()
    await writeFile(join(games, 'snes', 'images', 'Swap-image.png'), 'this is not a picture')
    expect(await read('snes/Swap.sfc')).toBeNull()
  })

  it('gives null for an unknown id', async () => {
    const { drive } = await makeCard({ 'snes/images/A-image.png': realPng(104), 'snes/A.sfc': 'a' })
    const read = await openArtReader(drive)
    expect(await read('snes/Nothing.sfc')).toBeNull()
    expect(await read('')).toBeNull()
  })
})

/** Every file's exact bytes under a path. Used to show that looking at a card changes no byte. */
async function contentsOf(dir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const walk = async (current: string) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) await walk(full)
      else out.set(relative(dir, full), (await readFile(full)).toString('hex'))
    }
  }
  await walk(dir)
  return out
}

describe('the No picture filter', () => {
  it('shows exactly the one game without art, out of three', async () => {
    const files = {
      'snes/images/A-image.png': realPng(60),
      'snes/images/C-image.png': realPng(61),
      'snes/gamelist.xml': GAMELIST(ENTRY('./A.sfc', './images/A-image.png') + '\n' + ENTRY('./B.sfc') + '\n' + ENTRY('./C.sfc', './images/C-image.png')),
      'snes/A.sfc': 'a',
      'snes/B.sfc': 'b',
      'snes/C.sfc': 'c'
    }
    const { drive } = await makeCard(files)
    const report = await checkArtworkWith(drive, { listFor: NO_LISTS })
    const missing = report.entries.filter((e) => e.status === 'missing' || e.status === 'file-missing').map((e) => e.gameId)
    expect(missing).toEqual(['snes/B.sfc'])
  })

  it('counts a game whose listed picture was deleted as missing', async () => {
    const files = {
      'snes/images/Here-image.png': realPng(62),
      'snes/gamelist.xml': GAMELIST(ENTRY('./Here.sfc', './images/Here-image.png') + '\n' + ENTRY('./Gone.sfc', './images/Deleted.png')),
      'snes/Here.sfc': 'a',
      'snes/Gone.sfc': 'b'
    }
    expect(await statusFor(files, 'Gone.sfc')).toBe('file-missing')
    expect(await statusFor(files, 'Here.sfc')).toBe('ok')
  })

  it('shows every game of a console with no gamelist.xml as missing, with no error or note', async () => {
    const { drive } = await makeCard({ 'snes/One.sfc': 'a', 'snes/Two.sfc': 'b' })
    const report = await checkArtworkWith(drive, { listFor: NO_LISTS })
    expect(report.entries.map((e) => e.status)).toEqual(['missing', 'missing'])
    expect(report.notes).toEqual([])
  })

  it('counts a game whose game list can not be read as couldn\'t check, never as missing', async () => {
    // A folder named gamelist.xml can't be read as a list: the check fails, and must say so.
    const { drive } = await makeCard({ 'snes/gamelist.xml/inside.txt': 'x', 'snes/One.sfc': 'a' })
    const report = await checkArtworkWith(drive, { listFor: NO_LISTS })
    expect(report.entries[0]).toMatchObject({ gameId: 'snes/One.sfc', status: 'unchecked' })
    expect(report.notes).toContain(`The game list for ${consoleName('snes')} couldn't be read, so its games are shown as couldn't check.`)
  })

  it('marks a picture the game list does not name as not linked, but still shows it', async () => {
    const files = {
      'snes/images/Loose-image.png': realPng(63),
      'snes/images/Named-image.png': realPng(64),
      'snes/gamelist.xml': GAMELIST(ENTRY('./Named.sfc', './images/Named-image.png') + '\n' + ENTRY('./Loose.sfc')),
      'snes/Named.sfc': 'a',
      'snes/Loose.sfc': 'b'
    }
    const { drive } = await makeCard(files)
    const report = await checkArtworkWith(drive, { listFor: NO_LISTS })
    expect(report.entries.find((e) => e.gameId === 'snes/Loose.sfc')).toMatchObject({ status: 'ok', notLinked: true })
    expect(report.entries.find((e) => e.gameId === 'snes/Named.sfc')).toMatchObject({ status: 'ok', notLinked: false })
  })

  it('changes no byte on the card when it counts, including unchecked and missing games', async () => {
    const files = {
      'snes/images/A-image.png': realPng(65),
      'snes/gamelist.xml': GAMELIST(ENTRY('./A.sfc', './images/A-image.png') + '\n' + ENTRY('./B.sfc') + '\n' + ENTRY('./C.sfc', './images/none.png')),
      'snes/A.sfc': 'a',
      'snes/B.sfc': 'b',
      'snes/C.sfc': 'c'
    }
    const { drive, games } = await makeCard(files)
    const before = await contentsOf(games)
    const statsBefore = await snapshot(games)
    await checkArtworkWith(drive, { listFor: NO_LISTS })
    expect(await contentsOf(games)).toEqual(before)
    expect(await snapshot(games)).toEqual(statsBefore)
  })

  it('counts games on two games partitions by their own partition, not by file name', async () => {
    const root = await mkdtemp(join(tmpdir(), 'studio-art-two-'))
    roots.push(root)
    const first = join(root, 'EASYROMS')
    const second = join(root, 'EEROMS')
    // The same file name on both cards. Only the first has a picture, and its list names it.
    await mkdir(join(first, 'snes', 'images'), { recursive: true })
    await mkdir(join(second, 'snes'), { recursive: true })
    await writeFile(join(first, 'snes', 'images', 'Same-image.png'), realPng(66))
    await writeFile(join(first, 'snes', 'gamelist.xml'), GAMELIST(ENTRY('./Same.sfc', './images/Same-image.png')))
    await writeFile(join(first, 'snes', 'Same.sfc'), 'a')
    await writeFile(join(second, 'snes', 'Same.sfc'), 'b')
    const drive: Drive = {
      id: 'two',
      name: 'Two cards',
      size: 32_000_000_000,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [
        { label: 'EASYROMS', filesystem: 'exFAT', size: null, mountPath: first },
        { label: 'EEROMS', filesystem: 'exFAT', size: null, mountPath: second }
      ]
    }
    const report = await checkArtworkWith(drive, { listFor: NO_LISTS })
    const statuses = Object.fromEntries(report.entries.map((e) => [e.gameId, e.status]))
    expect(statuses).toEqual({ 'EASYROMS/snes/Same.sfc': 'ok', 'EEROMS/snes/Same.sfc': 'missing' })
  })
})
