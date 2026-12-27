import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyPlan, listChanges, planFiles, undoChange } from '../src/core/changes'
import { consoleName } from '../src/core/consoles'
import { findUnusedMedia, readPictureThumbnail } from '../src/core/unused-media'
import type { Drive } from '../src/core/types'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])

let root: string
let games: string
let drive: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-media-'))
  games = join(root, 'EASYROMS')
  await mkdir(games, { recursive: true })
  drive = cardWith([{ label: 'EASYROMS', mountPath: games }])
  await buildFixture()
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function cardWith(parts: { label: string; mountPath: string }[]): Drive {
  return {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: parts.map((p) => ({ label: p.label, filesystem: 'exFAT', size: 32_000_000_000, mountPath: p.mountPath }))
  }
}

async function put(rel: string, content: string | Buffer = `data:${rel}`, base = games): Promise<void> {
  const abs = join(base, ...rel.split('/'))
  await mkdir(join(abs, '..'), { recursive: true })
  await writeFile(abs, content)
}

const GBA_LIST = `<?xml version="1.0"?>
<gameList>
  <game>
    <path>./Alpha (USA).zip</path>
    <name>Alpha</name>
    <image>./images/Alpha (USA)-image.png</image>
    <video>./videos/Alpha (USA)-video.mp4</video>
  </game>
  <game>
    <path>./Gamma (Europe).gba</path>
    <name>Gamma</name>
    <image>./images/Shared Art-image.png</image>
  </game>
  <game>
    <path>./Gamma (USA).gba</path>
    <name>Gamma</name>
    <image>./images/Shared Art-image.png</image>
  </game>
  <game>
    <path>./Tom &amp; Jerry (USA).gba</path>
    <name>Tom &amp; Jerry</name>
    <image>./images/Tom &amp; Jerry-listed.png</image>
  </game>
</gameList>
`

/** A small card: GBA with a list and art, a damaged PlayStation list, a Super Nintendo folder with no list, and a removed game's art. */
async function buildFixture(): Promise<void> {
  await put('gba/gamelist.xml', GBA_LIST)
  await put('gba/Alpha (USA).zip', 'alpha rom')
  await put('gba/images/Alpha (USA)-image.png', PNG)
  await put('gba/videos/Alpha (USA)-video.mp4', 'alpha video')
  await put('gba/Gamma (Europe).gba', 'gamma eu')
  await put('gba/Gamma (USA).gba', 'gamma us')
  await put('gba/images/Shared Art-image.png', PNG)
  await put('gba/Tom & Jerry (USA).gba', 'tom')
  await put('gba/images/Tom & Jerry-listed.png', PNG)
  await put('gba/Hacks/Beta Hack.zip', 'beta hack in a subfolder')
  await put('gba/images/Beta Hack-image.png', PNG)
  await put('gba/images/Alphabet-image.png', PNG)
  await put('gba/images/Removed Test-image.png', PNG)
  await put('gba/videos/Removed Test-video.mp4', 'removed video')
  await put('gba/images/themes/Retro-image.png', PNG)
  await put('gba/images/Notes.txt', 'not a picture')
  await put('gba/images/.hidden-image.png', PNG)

  await put('psx/gamelist.xml', '<gameList><game><path>./Glass.cue</path><image>./images/Glass-image.png</image>')
  await put('psx/Glass.cue', 'FILE "Glass.bin" BINARY\n')
  await put('psx/images/Glass-image.png', PNG)
  await put('psx/images/Lost-image.png', PNG)
  await put('psx/scph5501.bin', 'bios')

  await put('snes/Mario World.sfc', 'snes rom')
  await put('snes/images/Anything-image.png', PNG)

  await put('bios/scph1001.bin', 'bios folder')
  await put('themes/retro/images/Theme-image.png', PNG)
}

async function treeOf(base = games): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const walk = async (dir: string, rel: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      const abs = join(dir, entry.name)
      if (entry.isSymbolicLink()) out.set(childRel, `link:${await readlink(abs)}`)
      else if (entry.isDirectory()) {
        out.set(childRel, 'dir')
        await walk(abs, childRel)
      } else {
        out.set(childRel, createHash('sha256').update(await readFile(abs)).digest('hex'))
      }
    }
  }
  await walk(base, '')
  return out
}

describe('listing unused pictures and videos', () => {
  it("never lists a port's own pictures, or art for a game that is a folder", async () => {
    await put('ports/gamelist.xml', '<gameList><game><path>./Quest.sh</path><name>Quest</name></game></gameList>')
    await put('ports/Quest.sh')
    await put('ports/questdata/images/title.png', PNG)
    await put('ports/questdata/media/intro.mp4')
    await put('ports/Old Folder Game/data.bin')
    await put('ports/images/Old Folder Game-image.png', PNG)
    await put('ports/images/Long Gone-image.png', PNG)
    const found = await findUnusedMedia(drive)
    expect(found.candidates.map((c) => c.path).filter((p) => p.startsWith('ports/'))).toEqual(['ports/images/Long Gone-image.png'])
  })

  it('reads coded characters in a game list, and survives an impossible one', async () => {
    await put('snes/gamelist.xml', '<gameList><game><path>./x.sfc</path><name>X &#99999999; &#1114112;</name><image>./images/Kirby&#x27;s art.png</image></game></gameList>')
    await put("snes/images/Kirby's art.png", PNG)
    const found = await findUnusedMedia(drive)
    expect(found.candidates.map((c) => c.name)).not.toContain("Kirby's art.png")
  })

  it('lists only pictures and videos that no game uses, and never the art of a game that is on the card', async () => {
    const scan = await findUnusedMedia(drive)
    expect(scan.candidates.map((c) => [c.path, c.kind])).toEqual([
      ['gba/images/Alphabet-image.png', 'picture'],
      ['gba/images/Removed Test-image.png', 'picture'],
      ['gba/videos/Removed Test-video.mp4', 'video']
    ])
    expect(scan.bytes).toBe(
      (await lstat(join(games, 'gba/images/Alphabet-image.png'))).size +
        (await lstat(join(games, 'gba/images/Removed Test-image.png'))).size +
        'removed video'.length
    )
    expect(scan.candidates.every((c) => c.console === consoleName('gba'))).toBe(true)
    expect(scan.candidates[2]!.name).toBe('Removed Test-video.mp4')
  })

  it('keeps art named after a game in a subfolder, art named by a game list, and art shared by several entries', async () => {
    const { candidates } = await findUnusedMedia(drive)
    const paths = candidates.map((c) => c.path)
    expect(paths).not.toContain('gba/images/Beta Hack-image.png')
    expect(paths).not.toContain('gba/images/Alpha (USA)-image.png')
    expect(paths).not.toContain('gba/videos/Alpha (USA)-video.mp4')
    expect(paths).not.toContain('gba/images/Shared Art-image.png')
    expect(paths).not.toContain('gba/images/Tom & Jerry-listed.png')
    expect(paths).not.toContain('gba/images/Tom & Jerry-image.png')
  })

  it('never lists a picture in a console whose game list is damaged, and says so', async () => {
    const scan = await findUnusedMedia(drive)
    expect(scan.candidates.some((c) => c.path.startsWith('psx/'))).toBe(false)
    expect(scan.notes).toContain(`The game list for ${consoleName('psx')} is damaged, so its pictures and videos were skipped.`)
  })

  it('never lists a picture in a console with no game list, and says so', async () => {
    const scan = await findUnusedMedia(drive)
    expect(scan.candidates.some((c) => c.path.startsWith('snes/'))).toBe(false)
    expect(scan.notes).toContain(`${consoleName('snes')} has no game list, so its pictures and videos were skipped.`)
  })

  it('never lists theme or BIOS files, not even a theme picture inside a console media folder', async () => {
    const { candidates } = await findUnusedMedia(drive)
    const paths = candidates.map((c) => c.path)
    expect(paths.some((p) => p.includes('themes') || p.includes('bios'))).toBe(false)
    expect(paths).not.toContain('gba/images/themes/Retro-image.png')
  })

  it('never lists text files, hidden files or links', async () => {
    const { candidates } = await findUnusedMedia(drive)
    const names = candidates.map((c) => c.name)
    expect(names).not.toContain('Notes.txt')
    expect(names).not.toContain('.hidden-image.png')
  })

  it('looks at the card and changes nothing on it', async () => {
    const before = await treeOf()
    await findUnusedMedia(drive)
    await readPictureThumbnail(drive, 'gba/images/Removed Test-image.png')
    expect(await treeOf()).toEqual(before)
  })

  it('counts a picture as used when a damaged list still names it', async () => {
    await put('gba/gamelist.xml', `<gameList><game><path>./Removed.zip</path><image>./images/Removed Test-image.png`)
    const { candidates, notes } = await findUnusedMedia(drive)
    expect(candidates.map((c) => c.path)).not.toContain('gba/images/Removed Test-image.png')
    expect(notes).toContain(`The game list for ${consoleName('gba')} is damaged, so its pictures and videos were skipped.`)
  })

  it('skips a console whose game list has no games in it, as it might have been emptied by mistake', async () => {
    await put('gba/gamelist.xml', '<gameList />')
    const { candidates, notes } = await findUnusedMedia(drive)
    expect(candidates.some((c) => c.path.startsWith('gba/'))).toBe(false)
    expect(notes).toContain(`The game list for ${consoleName('gba')} has no games in it, so its pictures and videos were skipped.`)
  })

  it('treats a list it cannot read as damaged, and a card with no games partition as empty', async () => {
    await rm(join(games, 'gba', 'gamelist.xml'))
    await mkdir(join(games, 'gba', 'gamelist.xml'), { recursive: true })
    const { candidates, notes } = await findUnusedMedia(drive)
    expect(candidates.some((c) => c.path.startsWith('gba/'))).toBe(false)
    expect(notes).toContain(`The game list for ${consoleName('gba')} is damaged, so its pictures and videos were skipped.`)

    const none = cardWith([{ label: 'OTHER', mountPath: join(root, 'nothing') }])
    expect(await findUnusedMedia(none)).toEqual({ candidates: [], bytes: 0, notes: ["The games partition couldn't be found."] })
  })

  it('refuses a card that is not a handheld card, and lists nothing', async () => {
    const system = { ...drive, system: true }
    expect(await findUnusedMedia(system)).toEqual({ candidates: [], bytes: 0, notes: ['This drive runs your computer.'] })
  })

  it('ignores a link in a media folder', async () => {
    try {
      await symlink(join(games, 'gba/images/Removed Test-image.png'), join(games, 'gba/images/Link-image.png'))
    } catch {
      return // this system gives no rights to make links
    }
    const { candidates } = await findUnusedMedia(drive)
    expect(candidates.map((c) => c.name)).not.toContain('Link-image.png')
  })

  it('takes the label first when the card has two games partitions', async () => {
    const second = join(root, 'EEROMS')
    await put('gba/gamelist.xml', '<gameList><game><path>./Other.zip</path></game></gameList>', second)
    await put('gba/images/Orphan-image.png', PNG, second)
    drive = cardWith([
      { label: 'EASYROMS', mountPath: games },
      { label: 'EEROMS', mountPath: second }
    ])
    const { candidates } = await findUnusedMedia(drive)
    expect(candidates.map((c) => c.path)).toContain('EEROMS/gba/images/Orphan-image.png')
    expect(candidates.map((c) => c.path)).toContain('EASYROMS/gba/images/Removed Test-image.png')
  })

  it('a removed game leaves its art to be found, and a plan from the list sets it aside and undo gives it back', async () => {
    const before = await treeOf()
    const scan = await findUnusedMedia(drive)
    const plan = await planFiles(
      drive,
      scan.candidates.map((c) => c.path),
      'Set aside 3 unused pictures and videos'
    )
    expect(plan.skipped).toEqual([])
    expect(plan.steps.map((s) => s.from).sort()).toEqual(scan.candidates.map((c) => c.path).sort())

    expect(await applyPlan(drive, plan)).toEqual({ status: 'done', changeId: plan.id, files: 3 })
    const afterMove = await treeOf()
    expect(afterMove.has('gba/images/Removed Test-image.png')).toBe(false)
    expect(afterMove.has('gba/images/Alpha (USA)-image.png')).toBe(true)
    expect((await listChanges(drive))[0]).toMatchObject({ title: 'Set aside 3 unused pictures and videos', files: 3, state: 'done' })

    expect(await undoChange(drive, plan.id)).toEqual({ status: 'done', files: 3 })
    const back = await treeOf()
    for (const [path, sha] of before) {
      if (path.startsWith('.rk3326-studio')) continue
      expect(back.get(path)).toBe(sha)
    }
    expect([...back.keys()].filter((k) => !k.startsWith('.rk3326-studio'))).toHaveLength(before.size)
  })

  it('handles 10,000 games quickly without losing any protection', async () => {
    const list: string[] = ['<?xml version="1.0"?>', '<gameList>']
    const pending: [string, string | Buffer][] = []
    for (let i = 0; i < 10_000; i++) {
      const name = `Bulk ${String(i).padStart(5, '0')} (USA)`
      pending.push([`snes/${name}.sfc`, 'rom'])
      // Every second game has a game-list entry; the others only have art named after them.
      if (i % 2 === 0) list.push(`<game><path>./${name}.sfc</path><name>Bulk ${i}</name><image>./images/${name}-image.png</image></game>`)
      pending.push([`snes/images/${name}-image.png`, PNG])
    }
    list.push('</gameList>')
    pending.push(['snes/gamelist.xml', list.join('\n')])
    // Written in batches, so the test never holds thousands of files open at once.
    for (let start = 0; start < pending.length; start += 500) {
      await Promise.all(pending.slice(start, start + 500).map(([rel, data]) => put(rel, data)))
    }
    const started = Date.now()
    const { candidates } = await findUnusedMedia(drive)
    expect(Date.now() - started).toBeLessThan(60_000)
    // Pictures named after a game on the card are kept, with or without a list entry. Only the odd one out is listed.
    const snes = candidates.filter((c) => c.path.startsWith('snes/')).map((c) => c.path)
    expect(snes).toEqual(['snes/images/Anything-image.png'])
  }, 120_000)
})

describe('thumbnails', () => {
  it('shows a real small picture, and nothing else', async () => {
    const bytes = await readPictureThumbnail(drive, 'gba/images/Removed Test-image.png')
    expect(bytes).not.toBeNull()
    expect(Buffer.from(bytes!).equals(PNG)).toBe(true)
  })

  it('gives nothing for a video, a text file dressed as a picture, a big picture, a folder, or a path that leaves the card', async () => {
    await put('gba/images/Fake-image.png', 'not really a picture')
    await put('gba/images/Huge-image.png', Buffer.concat([PNG, Buffer.alloc(600 * 1024)]))
    expect(await readPictureThumbnail(drive, 'gba/videos/Removed Test-video.mp4')).toBeNull()
    expect(await readPictureThumbnail(drive, 'gba/images/Fake-image.png')).toBeNull()
    expect(await readPictureThumbnail(drive, 'gba/images/Huge-image.png')).toBeNull()
    expect(await readPictureThumbnail(drive, 'gba/images')).toBeNull()
    expect(await readPictureThumbnail(drive, 'gba/../../outside-image.png')).toBeNull()
    expect(await readPictureThumbnail(drive, 'gba/images/Missing-image.png')).toBeNull()
  })

  it('gives nothing for a picture inside a theme or BIOS folder', async () => {
    expect(await readPictureThumbnail(drive, 'gba/images/themes/Retro-image.png')).toBeNull()
  })
})
