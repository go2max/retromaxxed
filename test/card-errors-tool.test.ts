import { describe, expect, it } from 'vitest'
import { tool } from '../src/main/tools/card-errors'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'

// Only refusal paths are exercised here. A valid target would start the real checker on this computer.
function context(drive: Drive): ToolContext {
  return {
    drive,
    vault: '/unused',
    signal: new AbortController().signal,
    progress() {},
    change: async <T>(task: () => Promise<T>) => task(),
    record: async () => {},
    askSave: async () => null,
    askOpen: async () => []
  } as ToolContext
}

const card: Drive = {
  id: '/dev/sdb',
  name: 'Card Reader',
  size: 64e9,
  bus: 'usb',
  removable: true,
  system: false,
  partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 60e9, mountPath: null, device: '/dev/sdb2' }]
}
const ownDisk: Drive = { ...card, system: true }

describe('card-errors tool', () => {
  it('has the id and group the app expects', () => {
    expect(tool.id).toBe('card-errors')
    expect(Object.keys(tool.actions).sort()).toEqual(['backup', 'check', 'compare', 'gate', 'list', 'steps'])
  })

  it.each(['backup', 'gate', 'compare'] as const)("refuses %s on a computer's own drive, with nothing made", async (action) => {
    const result = (await tool.actions[action]!(context(ownDisk), undefined)) as Record<string, unknown>
    expect(result.status === 'failed' || result.open === false || result.status === 'refused').toBe(true)
    expect(result.open === true || result.status === 'complete' || result.status === 'done').toBe(false)
  })

  it("lists nothing and says why for a computer's own drive", async () => {
    const view = (await tool.actions.list!(context(ownDisk), undefined)) as { refusal: string | null; partitions: unknown[] }
    expect(view.refusal).toBe('This drive runs your computer.')
    expect(view.partitions).toEqual([])
  })

  it('refuses a check on a computer drive, with no checker started', async () => {
    const result = await tool.actions.check!(context(ownDisk), { partition: 0 })
    expect(result).toMatchObject({ answer: 'could-not-check' })
  })

  it.each<[string, unknown]>([
    ['a path instead of a choice', { partition: '/dev/sdb2' }],
    ['a device name instead of a choice', { partition: '/dev/sdb2;reboot' }],
    ['an index past the end', { partition: 9 }],
    ['no choice at all', undefined],
    ['a list of choices', [0]]
  ])('refuses %s without starting a checker', async (_name, args) => {
    const result = await tool.actions.check!(context(card), args)
    expect(result).toMatchObject({ answer: 'could-not-check' })
  })
})
