import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false },
  dialog: {}
}))

import { tool } from '../src/main/tools/check-up'
import type { Drive } from '../src/core/types'

const roots: string[] = []
afterEach(async () => {
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true })
})

/** A made-up card: one partition with a cut-off squashfs, a zero-filled script and a healthy text file. */
async function card(): Promise<Drive> {
  const root = await mkdtemp(`${tmpdir()}/check-up-damaged-`)
  roots.push(root)
  await mkdir(`${root}/PortMaster/libs`, { recursive: true })
  const squash = Buffer.alloc(200)
  Buffer.from('hsqs').copy(squash, 0)
  squash.writeBigUInt64LE(9000n, 40)
  await writeFile(`${root}/PortMaster/libs/cut.squashfs`, squash)
  await writeFile(`${root}/zeros.sh`, Buffer.alloc(64, 0))
  await writeFile(`${root}/readme.txt`, 'hello')
  return {
    id: 'test-drive-1',
    name: 'Made-up card',
    size: 16 * 1024 * 1024 * 1024,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'BOOT', filesystem: 'fat', size: null, mountPath: root }]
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
    askSave: async () => null
  } as unknown as Parameters<NonNullable<typeof tool.actions.damaged>>[0]
}

describe('check-up: damaged files action', () => {
  it('lists the damaged files worst first, with the partition name and no computer path', async () => {
    const drive = await card()
    const out = (await tool.actions.damaged!(context(drive), undefined)) as {
      status: string
      findings: { path: string; severity: string; partition: string }[]
      manyAdvice: string | null
    }
    expect(out.status).toBe('done')
    expect(out.findings.map((f) => `${f.severity}:${f.path}`)).toEqual([
      'damaged:PortMaster/libs/cut.squashfs',
      'damaged:zeros.sh'
    ])
    expect(out.findings.every((f) => f.partition === 'BOOT')).toBe(true)
    expect(JSON.stringify(out)).not.toContain(drive.partitions[0]!.mountPath!)
    expect(out.manyAdvice).toBeNull()
  })

  it('refuses a drive that is not a card, before reading anything', async () => {
    const drive = await card()
    const out = (await tool.actions.damaged!(context({ ...drive, removable: false }), undefined)) as { status: string }
    expect(out.status).toBe('unavailable')
  })

  it('says so when a check was stopped', async () => {
    const drive = await card()
    const controller = new AbortController()
    controller.abort()
    const out = (await tool.actions.damaged!(context(drive, controller.signal), undefined)) as { cancelled: boolean; findings: unknown[] }
    expect(out.cancelled).toBe(true)
    expect(out.findings).toEqual([])
  })
})
