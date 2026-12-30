import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { tool } from '../src/main/tools/ports'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'

/*
 * The window's way, through the tool's own actions: list, preview, a file added to the port's folder, then apply.
 * The set-aside must refuse, and the card must stay as it was. Test folders are in the system temp folder.
 */
let root = ''
let vault = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ports-window-'))
  vault = await mkdtemp(join(tmpdir(), 'ports-window-vault-'))
  await mkdir(join(root, 'ports', 'hero'), { recursive: true })
  await writeFile(join(root, 'ports', 'hero.sh'), '#!/bin/sh\necho hero\n')
  await writeFile(join(root, 'ports', 'hero', 'game.bin'), Buffer.alloc(50, 7))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
  await rm(vault, { recursive: true, force: true })
})

function driveAt(mountPath: string): Drive {
  return {
    id: '/dev/test-card',
    name: 'Test card',
    size: 32 * 1024 * 1024 * 1024,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: null, mountPath }]
  }
}

function context(drive: Drive): ToolContext {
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

async function files(folder: string, rel = ''): Promise<string[]> {
  const out: string[] = []
  for (const e of await readdir(join(folder, rel), { withFileTypes: true })) {
    if (e.name === '.rk3326-studio') continue
    const r = rel ? `${rel}/${e.name}` : e.name
    if (e.isDirectory()) out.push(...(await files(folder, r)))
    else out.push(r)
  }
  return out.sort()
}

describe('ports: the window\'s own order of presses', () => {
  it('a file added after the preview is not moved, the set-aside is refused, and the card stays as it was', async () => {
    const drive = driveAt(root)
    const ctx = context(drive)
    const listed = (await tool.actions.list!(ctx, undefined)) as { signature: string; rows: { id: number; name: string }[] }
    const id = listed.rows.find((r) => r.name === 'hero')!.id
    const preview = (await tool.actions.preview!(ctx, { ids: [id], signature: listed.signature })) as { status: string; planId: string }
    expect(preview.status).toBe('previewed')

    await writeFile(join(root, 'ports', 'hero', 'added-later.txt'), 'added after the preview\n')
    const before = await files(root)

    const applied = (await tool.actions.apply!(ctx, { planId: preview.planId })) as { status: string }
    expect(applied.status).toBe('refused')
    expect(await files(root)).toEqual(before)
    expect(await readFile(join(root, 'ports', 'hero', 'added-later.txt'), 'utf8')).toBe('added after the preview\n')
    expect(await readFile(join(root, 'ports', 'hero.sh'), 'utf8')).toMatch(/hero/)
  })

  it('without a change after the preview, the set-aside works and the port is moved', async () => {
    const drive = driveAt(root)
    const ctx = context(drive)
    const listed = (await tool.actions.list!(ctx, undefined)) as { signature: string; rows: { id: number; name: string }[] }
    const id = listed.rows.find((r) => r.name === 'hero')!.id
    const preview = (await tool.actions.preview!(ctx, { ids: [id], signature: listed.signature })) as { planId: string }
    const applied = (await tool.actions.apply!(ctx, { planId: preview.planId })) as { status: string }
    expect(applied.status).toBe('done')
    expect(await files(root)).not.toContain('ports/hero.sh')
  })
})
