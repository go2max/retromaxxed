import { mkdtemp, mkdir, readFile, rm, writeFile, readdir, lstat, appendFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { tool, listNames } from '../src/main/tools/game-importer'
import type { LedgerEntry } from '../src/core/ledger'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'

/*
 * The tool end to end, with a fake file dialog. Every returned value and every ledger entry is checked for the
 * computer's folder names: none may appear.
 */

let work: string
let computer: string
let card: string
let drive: Drive
let ledger: LedgerEntry[]
let picks: string[]
let controller: AbortController
let progressHook: ((done: number, total: number) => void) | null

function cardFor(root: string): Drive {
  return {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: root }]
  }
}

function ctx(): ToolContext {
  return {
    drive,
    vault: join(work, 'vault'),
    signal: controller.signal,
    progress: (done: number, total: number) => progressHook?.(done, total),
    change: async (task: () => Promise<unknown>) => task(),
    record: async (entry: Omit<LedgerEntry, 'when' | 'appVersion'>) => {
      ledger.push({ ...entry, when: new Date(), appVersion: 'test' } as LedgerEntry)
    },
    askSave: async () => null,
    askOpen: async () => picks
  } as unknown as ToolContext
}

async function write(abs: string, text: string): Promise<void> {
  await writeFile(abs, text)
}

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'importer-tool-'))
  computer = join(work, 'My Games (private)')
  card = join(work, 'card')
  await mkdir(computer, { recursive: true })
  await mkdir(join(card, 'gba'), { recursive: true })
  await mkdir(join(card, 'psx'), { recursive: true })
  drive = cardFor(card)
  ledger = []
  picks = []
  controller = new AbortController()
  progressHook = null
})

afterEach(async () => {
  await rm(work, { recursive: true, force: true })
})

const act = (name: string, args?: unknown) => (tool.actions[name] as (c: ToolContext, a?: unknown) => Promise<any>)(ctx(), args)

function noComputerPath(value: unknown): void {
  const text = JSON.stringify(value)
  expect(text).not.toContain('My Games (private)')
  expect(text).not.toContain(work)
  expect(text).not.toContain(card)
}

describe('game importer tool', () => {
  it('chooses, plans and copies one file, and never returns a computer path', async () => {
    await write(join(computer, 'Mario.gba'), 'mario bytes')
    picks = [join(computer, 'Mario.gba')]
    const chosen = await act('choose')
    expect(chosen.status).toBe('ok')
    expect(chosen.items[0]).toMatchObject({ name: 'Mario.gba', status: 'ready', console: 'Game Boy Advance', to: 'gba/Mario.gba' })
    noComputerPath(chosen)

    const planned = await act('plan', { planId: chosen.planId, choices: {} })
    expect(planned.status).toBe('ok')
    const copied = await act('copy', { planId: chosen.planId, choices: {} })
    expect(copied.status).toBe('done')
    expect(copied.message).toBe('1 file copied.')
    expect(await readFile(join(card, 'gba', 'Mario.gba'), 'utf8')).toBe('mario bytes')
    noComputerPath(copied)
    noComputerPath(ledger)
    expect(ledger).toHaveLength(1)
    expect(ledger[0]!.title).toBe('Imported 1 file')
  })

  it('warns about the same game from another region on the card, and a name clash, before copying', async () => {
    await write(join(card, 'gba', 'Metroid Fusion (USA).gba'), 'usa bytes')
    await write(join(card, 'gba', 'Mario.gba'), 'card mario')
    await write(join(computer, 'Metroid Fusion (Europe).gba'), 'eu bytes')
    await write(join(computer, 'Mario.gba'), 'new mario')
    picks = [join(computer, 'Metroid Fusion (Europe).gba'), join(computer, 'Mario.gba')]
    const chosen = await act('choose')
    expect(chosen.status).toBe('ok')
    const eu = chosen.items.find((i: { name: string }) => i.name.startsWith('Metroid'))
    expect(eu).toMatchObject({ status: 'ready' })
    expect(eu.warning).toContain('most likely the same game in another region')
    const mario = chosen.items.find((i: { name: string }) => i.name === 'Mario.gba')
    expect(mario.status).toBe('refused')
    expect(mario.reason).toContain('will be skipped')
    noComputerPath(chosen)
    await act('plan', { planId: chosen.planId, choices: {} })
    const copied = await act('copy', { planId: chosen.planId, choices: {} })
    expect(copied.status).toBe('done')
    expect(await readFile(join(card, 'gba', 'Mario.gba'), 'utf8')).toBe('card mario')
  })

  it('refuses a wrong plan id, and copies nothing', async () => {
    await write(join(computer, 'Mario.gba'), 'x')
    picks = [join(computer, 'Mario.gba')]
    await act('choose')
    const copied = await act('copy', { planId: 'not-the-plan', choices: {} })
    expect(copied.status).toBe('refused')
    expect(await readdir(join(card, 'gba'))).toEqual([])
  })

  it('refuses when the choices changed after the preview', async () => {
    await write(join(computer, 'a.zip'), 'zip')
    picks = [join(computer, 'a.zip')]
    const chosen = await act('choose')
    const previewed = await act('plan', { planId: chosen.planId, choices: { '.zip': 'amiga' } })
    expect(previewed.status).toBe('ok')
    const copied = await act('copy', { planId: chosen.planId, choices: { '.zip': 'arcade' } })
    expect(copied.status).toBe('refused')
    expect(await lstat(join(card, 'amiga', 'a.zip')).catch(() => null)).toBeNull()
  })

  it('shows a filled-in console with where it came from, and never returns a computer path', async () => {
    await write(join(computer, 'Mario.gba'), 'mario bytes')
    picks = [join(computer, 'Mario.gba')]
    const chosen = await act('choose')
    const planned = await act('plan', { planId: chosen.planId, choices: {} })
    expect(planned.status).toBe('ok')
    expect(planned.items[0]).toMatchObject({ folderFrom: 'one-console', folder: 'gba', folderReason: 'Only Game Boy Advance uses .gba files.' })
    expect(planned.typeChoices).toEqual([expect.objectContaining({ ext: '.gba', folder: 'gba', from: 'one-console', name: 'Game Boy Advance' })])
    noComputerPath(planned)
  })

  it('does not fill in a console for a type several consoles use, and the window must choose', async () => {
    await write(join(computer, 'a.zip'), 'zip')
    picks = [join(computer, 'a.zip')]
    const chosen = await act('choose')
    const planned = await act('plan', { planId: chosen.planId, choices: {} })
    expect(planned.items[0]).toMatchObject({ status: 'needs-choice', folder: null, folderFrom: null })
    expect(planned.typeChoices).toEqual([])
    expect(planned.needChoice[0].files).toBe(1)
    const copied = await act('copy', { planId: chosen.planId, choices: {} })
    expect(copied.status).toBe('refused')
    expect(await readdir(join(card, 'gba'))).toEqual([])
  })

  it('a choice the window sends for the wrong type is refused, and nothing changes on the card', async () => {
    await write(join(computer, 'Mario.gba'), 'mario bytes')
    picks = [join(computer, 'Mario.gba')]
    const chosen = await act('choose')
    const bad = await act('copy', { planId: chosen.planId, choices: { '.gba': 'psx' } })
    expect(bad.status).toBe('refused')
    expect(await readdir(join(card, 'gba'))).toEqual([])
    expect(ledger).toHaveLength(0)
  })

  it('refuses a choice the window invents, such as a folder path', async () => {
    await write(join(computer, 'a.zip'), 'zip')
    picks = [join(computer, 'a.zip')]
    const chosen = await act('choose')
    expect((await act('plan', { planId: chosen.planId, choices: { '.zip': '../../etc' } })).status).toBe('refused')
    expect((await act('plan', { planId: chosen.planId, choices: { 'zip': 'amiga' } })).status).toBe('refused')
  })

  it('refuses when a source file changed after it was picked, and leaves no file on the card', async () => {
    await write(join(computer, 'Mario.gba'), 'first')
    picks = [join(computer, 'Mario.gba')]
    const chosen = await act('choose')
    await appendFile(join(computer, 'Mario.gba'), ' and more')
    const planned = await act('plan', { planId: chosen.planId, choices: {} })
    expect(planned.status).toBe('ok')
    const copied = await act('copy', { planId: chosen.planId, choices: {} })
    expect(copied.status).not.toBe('done')
    expect(await readdir(join(card, 'gba'))).toEqual([])
    noComputerPath(copied)
  })

  it('refuses after the card was swapped for another one', async () => {
    await write(join(computer, 'Mario.gba'), 'x')
    picks = [join(computer, 'Mario.gba')]
    const chosen = await act('choose')
    const other = join(work, 'card-two')
    await mkdir(join(other, 'gba'), { recursive: true })
    drive = cardFor(other)
    const copied = await act('copy', { planId: chosen.planId, choices: {} })
    expect(copied.status).toBe('refused')
    expect(await readdir(join(other, 'gba'))).toEqual([])
  })

  it('a copy cancelled halfway leaves no half file, and says which files did not copy', async () => {
    const size = 4 * 1024 * 1024
    await writeFile(join(computer, 'Big.gba'), Buffer.alloc(size, 7))
    picks = [join(computer, 'Big.gba')]
    const chosen = await act('choose')
    await act('plan', { planId: chosen.planId, choices: {} })
    progressHook = (done) => {
      if (done > size / 2) controller.abort()
    }
    const copied = await act('copy', { planId: chosen.planId, choices: {} })
    expect(copied.status).not.toBe('done')
    expect(copied.notCopied).toEqual(['Big.gba'])
    expect((await readdir(join(card, 'gba'))).filter((n) => n === 'Big.gba')).toEqual([])
    noComputerPath(copied)
    noComputerPath(ledger)
  })

  it('a bad link in the picks is refused, never followed', async () => {
    await write(join(computer, 'real.gba'), 'x')
    const { symlink } = await import('node:fs/promises')
    await symlink(join(computer, 'real.gba'), join(computer, 'Link.gba'))
    picks = [join(computer, 'Link.gba')]
    const chosen = await act('choose')
    expect(chosen.items[0]!.status).toBe('refused')
    expect(chosen.items[0]!.reason).toContain('link')
  })

  it('wording: "1 file", never "file(s)", and at most ten names then "and N more"', () => {
    const names = Array.from({ length: 22 }, (_, i) => `g${i}.gba`)
    const text = listNames(names)
    expect(text.split(', ')).toHaveLength(11)
    expect(text.endsWith('and 12 more')).toBe(true)
    expect(listNames(['a.gba'])).toBe('a.gba')
  })
})
