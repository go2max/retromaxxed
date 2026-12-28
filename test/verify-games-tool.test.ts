import { describe, expect, it } from 'vitest'
import { tool } from '../src/main/tools/verify-games'
import type { Drive } from '../src/core/types'
import type { ToolContext } from '../src/core/tool-types'

/** Only the parts of a context the actions touch. Nothing here writes. */
function contextFor(drive: Drive): ToolContext {
  return {
    drive,
    vault: '/unused',
    signal: new AbortController().signal,
    progress() {},
    async change<T>(task: () => Promise<T>) {
      return task()
    },
    async record() {},
    async askSave() {
      return null
    },
    async askOpen() {
      return []
    }
  }
}

const card: Drive = {
  id: 'test-card',
  name: 'Test card',
  size: 32_000_000_000,
  bus: 'usb',
  removable: true,
  system: false,
  partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: '/nonexistent/EASYROMS' }]
}

describe('the Check game files tool', () => {
  it('has the id and group the Tools tab expects', () => {
    expect(tool.id).toBe('verify-games')
    expect(Object.keys(tool.actions).sort()).toEqual(['check', 'chooseList', 'consoles', 'renameApply', 'renamePreview'])
  })

  it('refuses a rename preview or apply with made-up ids, and changes nothing', async () => {
    const preview = (await tool.actions.renamePreview!(contextFor(card), { listId: 'made-up', folder: 'nes', fileId: 1 })) as { ok: boolean }
    expect(preview.ok).toBe(false)
    const apply = (await tool.actions.renameApply!(contextFor(card), { previewId: 'made-up' })) as { ok: boolean }
    expect(apply.ok).toBe(false)
    const junk = (await tool.actions.renameApply!(contextFor(card), { previewId: { path: '/etc/passwd' } })) as { ok: boolean }
    expect(junk.ok).toBe(false)
  })

  it('refuses a drive that runs the computer, before looking at anything on it', async () => {
    const answer = (await tool.actions.consoles!(contextFor({ ...card, system: true }), {})) as { ok: boolean; message: string }
    expect(answer.ok).toBe(false)
    expect(answer.message).toBe('This drive runs your computer.')
  })

  it('refuses a check with no list loaded, whatever the arguments say', async () => {
    const answer = (await tool.actions.check!(contextFor(card), { listId: 'made-up', folder: 'nes', mode: 'quick' })) as { ok: boolean }
    expect(answer.ok).toBe(false)
  })

  it('refuses arguments that are not a list id, a console and a mode', async () => {
    const context = contextFor(card)
    for (const args of [null, 'nes', { listId: 1, folder: 'nes', mode: 'quick' }, { listId: 'x', folder: '../etc', mode: 'quick' }, { listId: 'x', folder: 'nes', mode: 'delete' }]) {
      const answer = (await tool.actions.check!(context, args)) as { ok: boolean; message: string }
      expect(answer.ok).toBe(false)
      expect(answer.message).toBe('Choose a console and a list first.')
    }
  })
})
