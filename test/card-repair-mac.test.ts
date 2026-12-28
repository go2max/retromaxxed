import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBackup } from '../src/core/backup'
import { MAC_NOTE } from '../src/core/card-errors'
import { macGateStart, MAC_WINDOW_MS, recordFileOf, repairGate, repairSteps, withSaveFailure } from '../src/core/card-repair'
import { actionsFor } from '../src/main/tools/card-errors'
import { makeSampleCard } from '../src/core/sample'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'

const T0 = new Date(2026, 0, 2, 10, 0, 0)
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000)

let root: string
let vault: string
let card: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-repair-mac-'))
  vault = join(root, 'vault')
  card = await makeSampleCard(join(root, 'card'))
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(T0)
})

afterEach(async () => {
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
})

function context(drive: Drive = card): ToolContext {
  return {
    drive,
    vault,
    signal: new AbortController().signal,
    progress() {},
    change: async <T>(task: () => Promise<T>) => task(),
    record: async () => {},
    askSave: async () => null,
    askOpen: async () => []
  } as ToolContext
}

describe('a result that could not be saved', () => {
  const found = { answer: 'errors-found' as const, message: 'Errors found.', steps: [{ text: 'Run First Aid.' }], output: '' }

  it('keeps the finding, its message and closes the steps', () => {
    const out = withSaveFailure(found, false)
    expect(out.answer).toBe('errors-found')
    expect(out.message).toContain('Errors found.')
    expect(out.message).toContain("This app couldn't save this result, so the repair steps stay closed. Make a backup, then check again.")
    expect(out.steps).toEqual([])
    expect(out.recorded).toBe(false)
  })

  it('keeps the steps and marks it recorded when the save worked', () => {
    const out = withSaveFailure(found, true)
    expect(out.message).toBe('Errors found.')
    expect(out.steps).toEqual(found.steps)
    expect(out.recorded).toBe(true)
  })
})

describe('the 24-hour start for macOS, through the same gate', () => {
  it('starts 24 hours before now', () => {
    expect(macGateStart(at(120)).at).toEqual(new Date(at(120).getTime() - MAC_WINDOW_MS))
  })

  it('opens for a good backup made after the start', async () => {
    await createBackup(card, vault)
    const gate = await repairGate(card, vault, recordFileOf(vault), { at: at(-60), reason: 'x' })
    expect(gate.open).toBe(true)
  })

  it('stays closed, with the 24-hour reason, when the backup is older than the start', async () => {
    await createBackup(card, vault)
    const gate = await repairGate(card, vault, recordFileOf(vault), { at: at(30), reason: 'No backup in the last 24 hours.' })
    expect(gate).toMatchObject({ open: false, reason: 'No backup in the last 24 hours.' })
  })
})

describe('the macOS path, with the platform passed in', () => {
  it('lists the partitions and says the app cannot check a Mac', async () => {
    const view = (await actionsFor('darwin').list!(context(), undefined)) as { platform: string; unavailable: string; partitions: unknown[] }
    expect(view.platform).toBe('darwin')
    expect(view.unavailable).toBe(MAC_NOTE)
    expect(view.partitions.length).toBe(2)
  })

  it('gives Disk Utility steps with the button names, and says the backup comes first', () => {
    const text = repairSteps('darwin', { label: 'EASYROMS', filesystem: 'exFAT', size: 55_000_000_000 })
      .map((s) => s.text)
      .join(' ')
    expect(text).toContain('First Aid button')
    expect(text).toContain('click Run')
    expect(text).toContain('click Done')
    expect(text).toContain('the backup must come first')
  })

  it('gives the same steps through the action, for the chosen partition', async () => {
    const steps = (await actionsFor('darwin').steps!(context(), { partition: 2 })) as { text: string }[]
    expect(steps.map((s) => s.text).join(' ')).toContain('labelled "EASYROMS"')
  })

  it('keeps the First Aid steps locked until a backup from the last 24 hours exists', async () => {
    const gate = (await actionsFor('darwin').gate!(context(), undefined)) as { open: boolean; reason: string }
    expect(gate.open).toBe(false)
    expect(gate.reason).toContain('last 24 hours')
  })

  it('opens after a backup, then compares, with no check and no record needed', async () => {
    const backup = (await actionsFor('darwin').backup!(context(), undefined)) as { status: string; check: string }
    expect(backup.status === 'complete' || backup.status === 'incomplete').toBe(true)
    expect(backup.check).toBe('good')
    const gate = (await actionsFor('darwin').gate!(context(), undefined)) as { open: boolean }
    expect(gate.open).toBe(true)
    const compare = (await actionsFor('darwin').compare!(context(), undefined)) as { status: string }
    expect(compare.status).toBe('done')
  })

  it('does not change the Linux path: no record means the gate stays closed', async () => {
    const gate = (await actionsFor('linux').gate!(context(), undefined)) as { open: boolean; reason: string }
    expect(gate.open).toBe(false)
    expect(gate.reason).toContain('No errors are recorded')
  })
})
