import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyRename, listChanges, undoChange } from '../src/core/changes'
import { previewGameRename } from '../src/core/rename-game'
import { isSaveFileName } from '../src/core/saves'
import type { Drive } from '../src/core/types'

const STUDIO = '.rk3326-studio'
const LABEL = 'EASYROMS'
const FOLDER = 'snes'
const ORIGINAL = '<gameList>\n  <game>\n    <path>./Game.sfc</path>\n    <name>Game</name>\n    <image>./downloaded_images/Game.png</image>\n  </game>\n</gameList>\n'

let root: string
let games: string
let drive: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-rename-game-'))
  games = join(root, LABEL)
  drive = {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: LABEL, filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
  } as unknown as Drive
  await resetCard()
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function resetCard(): Promise<void> {
  await rm(games, { recursive: true, force: true })
  const files: Record<string, string> = {
    [`${FOLDER}/Game.sfc`]: 'game rom bytes',
    [`${FOLDER}/Game.srm`]: 'the save',
    [`${FOLDER}/Game.state1`]: 'a savestate',
    [`${FOLDER}/downloaded_images/Game.png`]: 'picture',
    [`${FOLDER}/Other.sfc`]: 'another game',
    [`${FOLDER}/gamelist.xml`]: ORIGINAL
  }
  for (const [rel, text] of Object.entries(files)) {
    const abs = join(games, ...rel.split('/'))
    await mkdir(join(abs, '..'), { recursive: true })
    await writeFile(abs, text)
    await utimes(abs, 1_700_000_000, 1_700_000_000)
  }
}

/** Every file in the games folder except the studio folder: path and bytes. */
async function snapshot(): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const walk = async (dir: string, rel: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (rel === '' && entry.name === STUDIO) continue
      const r = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) await walk(join(dir, entry.name), r)
      else out.set(r, (await readFile(join(dir, entry.name))).toString('base64'))
    }
  }
  await walk(games, '')
  return out
}

describe('previewGameRename and applyRename, end to end on a console folder', () => {
  it('renames the game, its saves and picture, and its gamelist entry; the save is still found under the new name; undo restores every byte', async () => {
    const start = await snapshot()
    const preview = await previewGameRename({ root: games, folder: FOLDER, file: 'Game.sfc', newName: 'Game (USA).sfc', matchedAs: 'whole-file' })
    expect(preview.plan.ok, preview.plan.refusals.join(' ')).toBe(true)
    expect(preview.summary.moves.map((m) => m.from).sort()).toEqual(
      ['Game.sfc', 'Game.srm', 'Game.state1', 'downloaded_images/Game.png'].map((p) => `${FOLDER}/${p}`).sort()
    )
    expect(preview.summary.edits).toEqual([`${FOLDER}/gamelist.xml`])

    const outcome = await applyRename(drive, { label: LABEL, title: 'Rename Game', moves: preview.moves, edits: preview.edits })
    expect(outcome).toMatchObject({ status: 'done' })
    const changeId = (outcome as { changeId: string }).changeId

    // The save is found again under the new name: a save file, and it starts with the new name.
    const names = await readdir(join(games, FOLDER))
    const saves = names.filter((n) => isSaveFileName(n))
    expect(saves.sort()).toEqual(['Game (USA).srm', 'Game (USA).state1'])
    for (const save of saves) expect(save.startsWith('Game (USA).')).toBe(true)
    expect(await readFile(join(games, FOLDER, 'Game (USA).srm'), 'utf8')).toBe('the save')
    expect(await readFile(join(games, FOLDER, 'gamelist.xml'), 'utf8')).toContain('./Game (USA).sfc')
    expect(await readFile(join(games, FOLDER, 'gamelist.xml'), 'utf8')).toContain('./downloaded_images/Game (USA).png')

    expect(await undoChange(drive, changeId)).toEqual({ status: 'done', files: 5 })
    expect(await snapshot()).toEqual(start)
    expect((await listChanges(drive))[0]).toMatchObject({ id: changeId, state: 'undone' })
  })

  it('refuses a taken name and a name that differs only in capitals, and changes nothing', async () => {
    await writeFile(join(games, FOLDER, 'Game (USA).sfc'), 'another')
    const taken = await previewGameRename({ root: games, folder: FOLDER, file: 'Game.sfc', newName: 'Game (USA).sfc', matchedAs: 'whole-file' })
    expect(taken.plan.ok).toBe(false)
    await rm(join(games, FOLDER, 'Game (USA).sfc'))
    const caps = await previewGameRename({ root: games, folder: FOLDER, file: 'Game.sfc', newName: 'GAME.SFC', matchedAs: 'whole-file' })
    expect(caps.plan.ok).toBe(false)
    expect(await stat(join(games, FOLDER, 'Game.sfc'))).toBeTruthy()
  })

  it('refuses a rename when the list calls it a different kind of file', async () => {
    const preview = await previewGameRename({ root: games, folder: FOLDER, file: 'Game.sfc', newName: 'Game (USA).bin', matchedAs: 'whole-file' })
    expect(preview.plan.ok).toBe(false)
    expect(preview.plan.refusals[0]).toMatch(/different kind/)
  })

  it('refuses when gamelist.xml is not plain UTF-8, instead of rewriting it', async () => {
    await writeFile(join(games, FOLDER, 'gamelist.xml'), Buffer.from([0x3c, 0x67, 0xff, 0xfe, 0x3e]))
    const preview = await previewGameRename({ root: games, folder: FOLDER, file: 'Game.sfc', newName: 'Game (USA).sfc', matchedAs: 'whole-file' })
    expect(preview.plan.ok).toBe(false)
    expect(preview.plan.refusals.join(' ')).toMatch(/UTF-8/)
  })

  it('leaves a link alone, says so, and does not follow it', async () => {
    await symlink(join(games, FOLDER, 'Other.sfc'), join(games, FOLDER, 'alias.sfc'))
    const preview = await previewGameRename({ root: games, folder: FOLDER, file: 'Game.sfc', newName: 'Game (USA).sfc', matchedAs: 'whole-file' })
    expect(preview.plan.ok).toBe(true)
    expect(preview.plan.notes.join(' ')).toMatch(/link/)
    expect(preview.summary.moves.some((m) => m.from.includes('alias'))).toBe(false)
  })

  it('refuses a match that was not exact, before reading anything', async () => {
    const preview = await previewGameRename({ root: games, folder: FOLDER, file: 'Game.sfc', newName: 'Game (USA).sfc', matchedAs: 'header-skipped' })
    expect(preview.plan.ok).toBe(false)
    expect(preview.moves).toEqual([])
  })
})
