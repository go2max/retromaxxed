import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { consolesForExt } from '../src/core/game-import'
import type { LedgerEntry } from '../src/core/ledger'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'

/*
 * Copy anyway (#362), end to end in the main process. The Safe Files answer is faked: a made-up file name decides
 * the verdict. No real sample, no network. The window is simulated by sending ids, never paths.
 */
vi.mock('../src/main/safe-files-gate', () => ({
  gateFile: async (_sha: string, kind: string) => {
    const name = currentName
    if (!name.startsWith('made-up-flagged')) return { block: null, note: 'Nobody reported a problem', warned: null }
    const block = "This file is flagged: 3 of 70 scanners warn: don't use it. It isn't copied."
    return { block, note: null, warned: { warnings: 3, scanners: 70 }, kind }
  },
}))
let currentName = ''

const { tool } = await import('../src/main/tools/game-importer')

let work: string
let computer: string
let card: string
let drive: Drive
let ledger: LedgerEntry[]
let picks: string[]

function ctx(): ToolContext {
  return {
    drive,
    vault: join(work, 'vault'),
    signal: new AbortController().signal,
    progress: () => undefined,
    change: async (task: () => Promise<unknown>) => task(),
    record: async (entry: Omit<LedgerEntry, 'when' | 'appVersion'>) => {
      ledger.push({ ...entry, when: new Date(), appVersion: 'test' } as LedgerEntry)
    },
    askSave: async () => null,
    askOpen: async () => picks,
  } as unknown as ToolContext
}

const act = (name: string, args?: unknown) => (tool.actions[name] as (c: ToolContext, a?: unknown) => Promise<any>)(ctx(), args)

/** Picks one file; the fake gate sees its name. */
async function chooseOne(name: string, text = 'made-up bytes') {
  await writeFile(join(computer, name), text)
  picks = [join(computer, name)]
  currentName = name
  return act('choose')
}

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'copy-anyway-'))
  computer = join(work, 'My Games (private)')
  card = join(work, 'card')
  await mkdir(computer, { recursive: true })
  await mkdir(join(card, 'nes'), { recursive: true })
  await mkdir(join(card, 'gba'), { recursive: true })
  drive = {
    id: 'test-card-anyway',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: card }],
  } as unknown as Drive
  ledger = []
  picks = []
})

afterEach(async () => {
  await rm(work, { recursive: true, force: true })
})

describe('copy anyway in the main process', () => {
  it('default: a flagged game is refused, and the row offers the choice', async () => {
    const chosen = await chooseOne('made-up-flagged.nes')
    expect(chosen.items[0]).toMatchObject({ status: 'refused', copyAnyway: true, chosen: false })
    const copied = await act('copy', { planId: chosen.planId, choices: {}, anyway: [] })
    expect(copied.status).toBe('refused')
    expect(await readFileExists(join(card, 'nes', 'made-up-flagged.nes'))).toBe(false)
  })

  it('a chosen file is copied, only that file, and History says it was copied although the scanners warned', async () => {
    const chosen = await chooseOne('made-up-flagged.nes')
    const choices = { '.nes': 'nes' }
    const planned = await act('plan', { planId: chosen.planId, choices, anyway: [0] })
    expect(planned.items[0]).toMatchObject({ status: 'ready', chosen: true })
    const copied = await act('copy', { planId: chosen.planId, choices, anyway: [0] })
    expect(copied.status).toBe('done')
    expect(await readFile(join(card, 'nes', 'made-up-flagged.nes'), 'utf8')).toBe('made-up bytes')
    expect(ledger).toHaveLength(1)
    expect(ledger[0]!.reason).toBe('Copied although 3 of 70 scanners warned: made-up-flagged.nes.')
  })

  it('a second press takes the choice back: the copy is refused again', async () => {
    const chosen = await chooseOne('made-up-flagged.nes')
    await act('plan', { planId: chosen.planId, choices: {}, anyway: [0] })
    const back = await act('plan', { planId: chosen.planId, choices: {}, anyway: [] })
    expect(back.items[0]).toMatchObject({ status: 'refused', chosen: false })
    const copied = await act('copy', { planId: chosen.planId, choices: {}, anyway: [] })
    expect(copied.status).toBe('refused')
  })

  it('a program is never offered, and the window cannot ask for it', async () => {
    const chosen = await chooseOne('made-up-flagged-tool.sh')
    expect(chosen.items[0]).toMatchObject({ status: 'refused', copyAnyway: false })
    const planned = await act('plan', { planId: chosen.planId, choices: {}, anyway: [0] })
    expect(planned.status).toBe('refused')
    expect(planned.reason).toMatch(/not offered/)
  })

  it('a changed file is refused again, even when the choice was made', async () => {
    const chosen = await chooseOne('made-up-flagged.nes')
    await act('plan', { planId: chosen.planId, choices: {}, anyway: [0] })
    await writeFile(join(computer, 'made-up-flagged.nes'), 'other bytes!')
    const planned = await act('plan', { planId: chosen.planId, choices: {}, anyway: [0] })
    expect(planned.status).toBe('refused')
    expect(planned.reason).toMatch(/changed/)
    const copied = await act('copy', { planId: chosen.planId, choices: {}, anyway: [0] })
    expect(copied.status).toBe('refused')
    expect(await readFileExists(join(card, 'nes', 'made-up-flagged.nes'))).toBe(false)
  })

  it('a made-up id the main process never offered is refused, and so is a badly shaped list', async () => {
    const chosen = await chooseOne('made-up-flagged.nes')
    expect((await act('plan', { planId: chosen.planId, choices: {}, anyway: [5] })).status).toBe('refused')
    expect((await act('plan', { planId: chosen.planId, choices: {}, anyway: ['0'] })).status).toBe('refused')
    expect((await act('plan', { planId: chosen.planId, choices: {}, anyway: 'all' })).status).toBe('refused')
  })

  it('an archive is offered only once its destination is a console folder', async () => {
    const zipFolder = consolesForExt('.zip')[0]!.folder
    const chosen = await chooseOne('made-up-flagged.zip')
    expect(chosen.items[0]).toMatchObject({ copyAnyway: false })
    const withFolder = await act('plan', { planId: chosen.planId, choices: { '.zip': zipFolder }, anyway: [0] })
    expect(withFolder.items[0]).toMatchObject({ status: 'ready', copyAnyway: true, chosen: true })
  })

  it('a warned file that waited for its console can still be copied anyway after the others were added', async () => {
    const names = ['made-up-flagged-a.gba', 'made-up-flagged-b.bin']
    for (const n of names) await writeFile(join(computer, n), `made-up bytes ${n}`)
    picks = names.map((n) => join(computer, n))
    currentName = names[0]!
    const plan = await act('choose')
    await act('plan', { planId: plan.planId, choices: {}, zipFolders: [], anyway: [0, 1] })
    const first = await act('copy', { planId: plan.planId, choices: {}, zipFolders: [], anyway: [0, 1] })
    expect(first.status).toBe('done')
    const choices = { '.bin': '3do' }
    const shown = await act('plan', { planId: first.next.planId, choices, zipFolders: [], anyway: [0] })
    expect(shown.status).toBe('ok')
    const second = await act('copy', { planId: first.next.planId, choices, zipFolders: [], anyway: [0] })
    expect(second.status).toBe('done')
    expect(await readFile(join(card, '3do', names[1]!), 'utf8')).toContain(names[1])
  })
})

async function readFileExists(path: string): Promise<boolean> {
  return readFile(path).then(() => true, () => false)
}
