import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyEdits, applyPlan, undoChange } from '../src/core/changes'
import { removeVideoTags } from '../src/core/gamelist-edit'
import {
  listConsoleVideos,
  listThemes,
  planConsoleVideos,
  planThemeSetAside,
  readActiveTheme,
  type ReadOptions
} from '../src/core/theme-video'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'
import { tool } from '../src/main/tools/theme-video'

let root: string
let games: string
let drive: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-theme-'))
  games = join(root, 'EASYROMS')
  await mkdir(games, { recursive: true })
  drive = {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
  }
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function put(rel: string, content: string | Buffer = `data:${rel}`): Promise<void> {
  const abs = join(games, ...rel.split('/'))
  await mkdir(join(abs, '..'), { recursive: true })
  await writeFile(abs, content)
}

/** Every file and link under the games folder, with a hash of its bytes. Used to show nothing changed. */
async function snapshot(dir = games, rel = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(join(dir), { withFileTypes: true })) {
    // The card's own history folder keeps a record of each change, undone ones included. Not card content.
    if (rel === '' && entry.name === '.rk3326-studio') continue
    const childRel = rel ? `${rel}/${entry.name}` : entry.name
    const abs = join(dir, entry.name)
    if (entry.isSymbolicLink()) out.push(`${childRel} -> link`)
    else if (entry.isDirectory()) {
      out.push(`${childRel}/`)
      out.push(...(await snapshot(abs, childRel)))
    } else {
      const hash = createHash('sha256').update(await readFile(abs)).digest('hex')
      out.push(`${childRel} ${hash}`)
    }
  }
  return out.sort()
}

function themeRow(list: Awaited<ReturnType<typeof listThemes>>, name: string) {
  const row = list.themes.find((t) => t.name === name)
  if (!row) throw new Error(`no theme row for ${name}`)
  return row
}

describe('listing themes', () => {
  it('lists every theme with its file count and size, and marks a theme with no picture', async () => {
    await put('themes/Pretty/theme.xml', '<theme/>')
    await put('themes/Pretty/preview.png', Buffer.alloc(400))
    await put('themes/Plain/theme.xml', '<theme/>')
    const list = await listThemes(drive)
    const pretty = themeRow(list, 'Pretty')
    expect(pretty.status).toBe('ok')
    expect(pretty.files).toBe(2)
    expect(pretty.bytes).toBe(Buffer.byteLength('<theme/>') + 400)
    expect(pretty.picture).toBe(true)
    const plain = themeRow(list, 'Plain')
    expect(plain.picture).toBe(false)
    expect(plain.notes).toEqual([])
  })

  it('shows a theme that is a link, does not follow it, and does not count it', async () => {
    await put('themes/Real/theme.xml', '<theme/>')
    await put('outside/big.bin', Buffer.alloc(5000))
    await mkdir(join(games, 'themes'), { recursive: true })
    await symlink(join(games, 'outside'), join(games, 'themes', 'Linked'))
    const list = await listThemes(drive)
    const linked = themeRow(list, 'Linked')
    expect(linked.status).toBe('link')
    expect(linked.files).toBe(0)
    expect(linked.bytes).toBe(0)
    const plan = await planThemeSetAside(drive, 'Linked')
    expect(plan.steps).toHaveLength(0)
    expect(plan.skipped.join(' ')).toContain('link')
  })

  it('marks a folder it cannot read as unreadable, never as fine or empty', async () => {
    await put('themes/Good/theme.xml', '<theme/>')
    await put('themes/Broken/theme.xml', '<theme/>')
    await put('themes/Broken/sub/deep.xml', '<theme/>')
    const readDir: ReadOptions['readDir'] = async (abs) => {
      if (abs.endsWith(join('Broken', 'sub'))) throw Object.assign(new Error('denied'), { code: 'EACCES' })
      const { readdir: rd } = await import('node:fs/promises')
      return rd(abs, { withFileTypes: true })
    }
    const list = await listThemes(drive, { readDir })
    const broken = themeRow(list, 'Broken')
    expect(broken.status).toBe('unreadable')
    expect(broken.notes.join(' ')).toContain("couldn't be read")
    expect(themeRow(list, 'Good').status).toBe('ok')
    const plan = await planThemeSetAside(drive, 'Broken', { readDir })
    expect(plan.steps).toHaveLength(0)
  })

  it('refuses a theme with 3,000 files, clearly, and changes nothing on the card', async () => {
    await put('themes/Huge/theme.xml', '<theme/>')
    for (let i = 0; i < 3000; i++) await put(`themes/Huge/art/${i}.txt`, 'x')
    await put('themes/Small/theme.xml', '<theme/>')
    const before = await snapshot()
    const list = await listThemes(drive)
    expect(themeRow(list, 'Huge').files).toBe(3001)
    const plan = await planThemeSetAside(drive, 'Huge')
    expect(plan.steps).toHaveLength(0)
    expect(plan.skipped.join(' ')).toContain('3,001 files')
    expect(plan.skipped.join(' ')).toContain('2,000')
    expect(await snapshot()).toEqual(before)
  })

  it('reads the theme in use from es_settings.cfg, and says so when it is missing', async () => {
    await put('themes/A/theme.xml', '<theme/>')
    await put('themes/B/theme.xml', '<theme/>')
    const none = await listThemes(drive)
    expect(none.inUse).toBeNull()
    expect(none.inUseNote).toContain("can't tell")
    await writeFile(join(games, 'es_settings.cfg'), '<?xml version="1.0"?>\n<settings>\n<string name="ThemeSet" value="A" />\n</settings>\n')
    const found = await listThemes(drive)
    expect(found.inUse).toBe('A')
    expect(await readActiveTheme(games)).toEqual({ name: 'A', note: 'The theme in use is A, from the menu\'s settings file.' })
  })

  it('refuses the theme in use, and the only theme', async () => {
    await put('themes/A/theme.xml', '<theme/>')
    await put('themes/B/theme.xml', '<theme/>')
    await writeFile(join(games, 'es_settings.cfg'), '<settings><string name="ThemeSet" value="A" /></settings>')
    const inUse = await planThemeSetAside(drive, 'A')
    expect(inUse.steps).toHaveLength(0)
    expect(inUse.skipped.join(' ')).toContain('in use')
    await rm(join(games, 'themes', 'B'), { recursive: true })
    const only = await planThemeSetAside(drive, 'A')
    expect(only.steps).toHaveLength(0)
    expect(only.skipped.join(' ')).toContain('only theme')
  })
})

describe('setting a theme aside', () => {
  it('moves every file of the theme into the archive, and undo gives back identical files', async () => {
    await put('themes/Old/theme.xml', '<theme>old</theme>')
    await put('themes/Old/art/one.png', Buffer.from([1, 2, 3, 4]))
    await put('themes/Keep/theme.xml', '<theme>keep</theme>')
    const before = await snapshot()
    const plan = await planThemeSetAside(drive, 'Old')
    expect(plan.steps).toHaveLength(2)
    const applied = await applyPlan(drive, plan)
    expect(applied.status).toBe('done')
    expect(await readdir(join(games, 'themes', 'Old'))).toEqual(['art'])
    const undone = await undoChange(drive, (applied as { changeId: string }).changeId)
    expect(undone.status).toBe('done')
    expect(await snapshot()).toEqual(before)
  })
})

describe('video previews by console', () => {
  const LIST = `<?xml version="1.0"?>
<gameList>
  <game>
    <path>./Alpha (USA).zip</path>
    <name>Alpha</name>
    <video>./videos/Alpha (USA)-video.mp4</video>
  </game>
  <game>
    <path>./Beta.zip</path>
    <name>Beta</name>
    <video>./videos/Beta-video.mp4</video>
  </game>
</gameList>
`

  it('lists each console with its videos and size, and says when the game list is missing', async () => {
    await put('gba/gamelist.xml', LIST)
    await put('gba/videos/Alpha (USA)-video.mp4', Buffer.alloc(900))
    await put('gba/videos/Beta-video.mp4', Buffer.alloc(100))
    await put('gbc/videos/Loose.mp4', Buffer.alloc(50))
    const rows = await listConsoleVideos(drive)
    const gba = rows.find((r) => r.folder === 'gba')!
    expect(gba.status).toBe('ok')
    expect(gba.videos).toBe(2)
    expect(gba.bytes).toBe(1000)
    const gbc = rows.find((r) => r.folder === 'gbc')!
    expect(gbc.status).toBe('no-gamelist')
    const plan = await planConsoleVideos(drive, 'gbc', null)
    expect(plan.plan.steps).toHaveLength(0)
    expect(plan.skipped.join(' ')).toContain('game list')
  })

  it('sets a console\'s videos aside and clears their game list entries; undo restores both exactly', async () => {
    await put('gba/gamelist.xml', LIST)
    await put('gba/videos/Alpha (USA)-video.mp4', Buffer.alloc(900))
    await put('gba/videos/Beta-video.mp4', Buffer.alloc(100))
    const before = await snapshot()
    const plan = await planConsoleVideos(drive, 'gba', null)
    expect(plan.plan.steps).toHaveLength(2)
    expect(plan.edit).not.toBeNull()
    const edit = await applyEdits(drive, { label: 'EASYROMS', title: 'Remove video tags', edits: [plan.edit!] })
    expect(edit.status).toBe('done')
    const moved = await applyPlan(drive, plan.plan)
    expect(moved.status).toBe('done')
    const text = await readFile(join(games, 'gba', 'gamelist.xml'), 'utf8')
    expect(text).not.toContain('<video>')
    expect(text).toContain('<name>Alpha</name>')
    expect(text).toContain('<name>Beta</name>')
    await undoChange(drive, (moved as { changeId: string }).changeId)
    await undoChange(drive, (edit as { changeId: string }).changeId)
    expect(await snapshot()).toEqual(before)
  })

  it('puts the game list back when the videos then could not be moved', async () => {
    await put('gba/gamelist.xml', LIST)
    await put('gba/videos/Alpha (USA)-video.mp4', Buffer.alloc(900))
    await put('gba/videos/Beta-video.mp4', Buffer.alloc(100))
    const context: ToolContext = {
      drive,
      vault: root,
      signal: new AbortController().signal,
      progress: () => {},
      change: async (task) => task(),
      record: async () => {},
      askSave: async () => null,
      askOpen: async () => []
    }
    const scanned = (await tool.actions.scan!(context, {})) as { consoles: { id: number }[] }
    expect(scanned.consoles).toHaveLength(1)
    const preview = (await tool.actions.previewVideos!(context, { id: scanned.consoles[0]!.id })) as { planId: string }
    // One video changes after the preview, so the move is refused.
    await put('gba/videos/Beta-video.mp4', Buffer.alloc(250))
    const before = await snapshot()
    const outcome = (await tool.actions.moveVideos!(context, { planId: preview.planId })) as { status: string }
    expect(outcome.status).toBe('failed')
    expect(await snapshot()).toEqual(before)
  })

  it('removes only the tags of videos being set aside', () => {
    const text = `<gameList>\n  <game>\n    <path>./A.zip</path>\n    <video>./videos/A.mp4</video>\n  </game>\n  <game>\n    <path>./B.zip</path>\n    <video>./videos/B.mp4</video>\n  </game>\n</gameList>\n`
    const out = removeVideoTags(text, (v) => v === 'videos/A.mp4')
    expect(out?.removed).toBe(1)
    expect(out?.text).not.toContain('videos/A.mp4')
    expect(out?.text).toContain('videos/B.mp4')
  })

  it('handles a game list with 10,000 entries and still lists correctly', async () => {
    const entries: string[] = []
    for (let i = 0; i < 10000; i++) {
      entries.push(`  <game>\n    <path>./Game ${i}.zip</path>\n    <name>Game ${i}</name>\n    <video>./videos/Game ${i}.mp4</video>\n  </game>`)
    }
    await put('gba/gamelist.xml', `<gameList>\n${entries.join('\n')}\n</gameList>\n`)
    for (let i = 0; i < 10000; i++) await put(`gba/videos/Game ${i}.mp4`, 'v')
    const rows = await listConsoleVideos(drive)
    expect(rows.find((r) => r.folder === 'gba')!.videos).toBe(10000)
    // Above one change's limit: refused clearly, nothing planned.
    const plan = await planConsoleVideos(drive, 'gba', null)
    expect(plan.plan.steps).toHaveLength(0)
    expect(plan.skipped.join(' ')).toContain('10,000 videos')
  })

  it('allows exactly the largest number of files one change may hold', async () => {
    await put('gba/gamelist.xml', '<gameList></gameList>')
    for (let i = 0; i < 2000; i++) await put(`gba/videos/v${i}.mp4`, 'v')
    const plan = await planConsoleVideos(drive, 'gba', null)
    expect(plan.plan.steps).toHaveLength(2000)
  })

  it('refuses a console with more videos than one change may hold, and changes nothing', async () => {
    await put('gba/gamelist.xml', '<gameList></gameList>')
    for (let i = 0; i < 2001; i++) await put(`gba/videos/v${i}.mp4`, 'v')
    const before = await snapshot()
    const plan = await planConsoleVideos(drive, 'gba', null)
    expect(plan.plan.steps).toHaveLength(0)
    expect(plan.skipped.join(' ')).toContain('2,001 videos')
    expect(await snapshot()).toEqual(before)
  })

  it('leaves a console alone when its video folder is a link, and says so', async () => {
    await put('gba/gamelist.xml', LIST)
    await put('outside/x.mp4', 'v')
    await symlink(join(games, 'outside'), join(games, 'gba', 'videos'))
    const rows = await listConsoleVideos(drive)
    expect(rows.find((r) => r.folder === 'gba')!.status).toBe('unreadable')
    const plan = await planConsoleVideos(drive, 'gba', null)
    expect(plan.plan.steps).toHaveLength(0)
  })
})

describe('looking changes nothing', () => {
  it('leaves the card exactly as it was after every listing', async () => {
    await put('themes/A/theme.xml', '<theme/>')
    await put('themes/A/preview.png', Buffer.alloc(10))
    await put('gba/gamelist.xml', '<gameList><game><path>./A.zip</path><video>./videos/A.mp4</video></game></gameList>')
    await put('gba/videos/A.mp4', Buffer.alloc(10))
    const before = await snapshot()
    await listThemes(drive)
    await listConsoleVideos(drive)
    await planThemeSetAside(drive, 'A')
    await planConsoleVideos(drive, 'gba', null)
    expect(await snapshot()).toEqual(before)
  })
})
