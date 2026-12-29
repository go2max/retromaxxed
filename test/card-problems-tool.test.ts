import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false },
  dialog: {},
  shell: { openExternal: async () => undefined },
  safeStorage: { isEncryptionAvailable: () => false },
  ipcMain: { handle: () => undefined },
}))

import { tool } from '../src/main/tools/check-up'
import type { Drive } from '../src/core/types'

const roots: string[] = []
afterEach(async () => {
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true })
})

// A made-up card: a cut-off squashfs, a zero-filled script, one healthy text file. Names are made up too.
async function card(): Promise<Drive> {
  const root = await mkdtemp(`${tmpdir()}/card-problems-tool-`)
  roots.push(root)
  await mkdir(`${root}/PortMaster/libs`, { recursive: true })
  const squash = Buffer.alloc(200)
  Buffer.from('hsqs').copy(squash, 0)
  squash.writeBigUInt64LE(9000n, 40)
  await writeFile(`${root}/PortMaster/libs/made-up.squashfs`, squash)
  await writeFile(`${root}/made-up-zeros.sh`, Buffer.alloc(64, 0))
  await writeFile(`${root}/made-up-readme.txt`, 'hello')
  return {
    id: 'test-drive-problems',
    name: 'Made-up card',
    size: 16 * 1024 * 1024 * 1024,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'BOOT', filesystem: 'fat', size: null, mountPath: root }],
  }
}

function context(drive: Drive, signal?: AbortSignal) {
  return {
    drive,
    signal,
    progress: () => undefined,
    vault: '',
    change: async () => ({ status: 'nothing' }),
    record: () => undefined,
    askSave: async () => null,
  } as unknown as Parameters<NonNullable<typeof tool.actions.problems>>[0]
}

describe('check-up: one list of problems (tool)', () => {
  it('a made-up card with damaged files gives the damaged-files problem first, with a count and no computer path', async () => {
    const drive = await card()
    const out = (await tool.actions.problems!(context(drive), undefined)) as { status: string; items: { id: string; status: string; count: number | null }[] }
    expect(out.status).toBe('done')
    expect(out.items[0]).toMatchObject({ id: 'damaged-files', status: 'problem', count: 2 })
    expect(JSON.stringify(out)).not.toContain(drive.partitions[0]!.mountPath!)
    expect(JSON.stringify(out)).not.toContain('made-up')
  })

  it('refuses a drive that is not a card, before reading anything', async () => {
    const drive = await card()
    const out = (await tool.actions.problems!(context({ ...drive, removable: false }), undefined)) as { status: string }
    expect(out.status).toBe('unavailable')
  })

  it('says so when it was stopped, and reads nothing more', async () => {
    const drive = await card()
    const controller = new AbortController()
    controller.abort()
    const out = (await tool.actions.problems!(context(drive, controller.signal), undefined)) as { status: string }
    expect(out.status).toBe('stopped')
  })
})
