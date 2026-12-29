import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false },
  dialog: {},
  shell: { openExternal: async () => undefined },
  safeStorage: { isEncryptionAvailable: () => false },
  ipcMain: { handle: () => undefined },
}))

import { tool } from '../src/main/tools/check-up'
import { DIRTY_SENTENCE } from '../src/core/exfat-check'
import { STORE_NAME, storeText } from '../src/core/exfat-store'
import { fingerprintOf } from '../src/core/save-vault'
import type { Drive } from '../src/core/types'
import type { PartitionCheck } from '../src/core/write-gate'

const roots: string[] = []
afterEach(async () => {
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true })
})

// A made-up card with every fault the list knows, in one place. Names are made up. Only the games folder is mounted
// for the exFAT partition; its file-list result is made-up and stored the way the card check stores it.
async function allFaultsCard(): Promise<{ drive: Drive; vault: string }> {
  const top = await mkdtemp(join(tmpdir(), 'card-problems-tool-'))
  roots.push(top)
  const boot = join(top, 'boot')
  const games = join(top, 'games')
  const vault = join(top, 'vault')
  await mkdir(boot, { recursive: true })
  await mkdir(join(games, 'gba'), { recursive: true })
  await mkdir(join(games, 'rk3326-studio'), { recursive: true })
  await mkdir(join(games, 'tools'), { recursive: true })
  await mkdir(vault, { recursive: true })
  // Damaged: a cut-off squashfs and a zero-filled script. Worth a look: an empty script.
  const squash = Buffer.alloc(200)
  Buffer.from('hsqs').copy(squash, 0)
  squash.writeBigUInt64LE(9000n, 40)
  await writeFile(join(games, 'made-up.squashfs'), squash)
  await writeFile(join(games, 'made-up-zeros.sh'), Buffer.alloc(64, 0))
  await writeFile(join(games, 'made-up-empty.sh'), '')
  // Duplicates: the same made-up game for two regions. Mac leftover: an AppleDouble file.
  await writeFile(join(games, 'gba', 'Made Up (USA).gba'), 'made-up game')
  await writeFile(join(games, 'gba', 'Made Up (Europe).gba'), 'made-up game')
  await writeFile(join(games, 'gba', '._Made Up (USA).gba'), Buffer.from([0x00, 0x05, 0x16, 0x07, 0, 0, 0, 0]))
  // The handheld app's report: a wrong time zone and saves only on closing.
  await writeFile(join(games, 'rk3326-studio', 'settings.conf'), 'timezone=Europe/London\n')
  // The autosave reading the handheld writes at each start (boot.sh): 0 means saves only on closing.
  await writeFile(join(games, 'rk3326-studio', 'helper.json'), JSON.stringify({ format: 1, autosave: 0 }))
  await writeFile(join(games, 'tools', 'RK3326 Studio.sh'), '# Version: 0.3.0\n# RK3326 Studio\n')
  const size = 8 * 1024 * 1024 * 1024
  const drive: Drive = {
    id: 'made-up-all-faults',
    name: 'Made-up card',
    size: 16 * 1024 * 1024 * 1024,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [
      { label: 'BOOT', filesystem: 'fat', size: 64 * 1024 * 1024, mountPath: boot },
      { label: 'EASYROMS', filesystem: 'exfat', size, mountPath: games, device: '/dev/made-up-not-a-device' },
    ] as unknown as Drive['partitions'],
  } as Drive
  // The file-list result: a "don't write" verdict with the shut-down sentence, stored for this card.
  const key = fingerprintOf(drive)!
  const check: PartitionCheck = {
    index: 1,
    label: 'EASYROMS',
    size,
    verdict: 'dont-write',
    headline: 'Made-up file list',
    lines: [DIRTY_SENTENCE, 'Some space is used by two files at once. Changing one can damage the other.'],
    when: new Date().toISOString(),
    direct: false,
  }
  await writeFile(join(vault, STORE_NAME), storeText(key, drive.id, [check]))
  return { drive, vault }
}

function context(drive: Drive, vault: string, signal?: AbortSignal) {
  return {
    drive,
    vault,
    signal,
    progress: () => undefined,
    change: async () => ({ status: 'nothing' }),
    record: () => undefined,
    askSave: async () => null,
  } as unknown as Parameters<NonNullable<typeof tool.actions.problems>>[0]
}

describe('check-up: the one list, through the tool', () => {
  it('a made-up card with every fault gives every fault, in the order the list defines', async () => {
    const { drive, vault } = await allFaultsCard()
    const out = (await tool.actions.problems!(context(drive, vault), undefined)) as {
      status: string
      items: { id: string; status: string; title: string; count: number | null; what: string }[]
    }
    expect(out.status).toBe('done')
    const problems = out.items.filter((i) => i.status === 'problem')
    expect(problems.map((i) => i.id)).toEqual([
      'card-files',
      'damaged-files',
      'shut-down',
      'wrong-clock',
      'duplicates',
      'mac-leftovers',
      'save-settings',
      'worth-a-look',
    ])
    expect(problems.every((p) => p.what.length > 10)).toBe(true)
    // Problems come before any unknown item, and nothing is shown as fine that was not checked.
    const firstUnknown = out.items.findIndex((i) => i.status === 'unknown')
    if (firstUnknown >= 0) expect(out.items.slice(firstUnknown).every((i) => i.status === 'unknown')).toBe(true)
    expect(problems.find((p) => p.id === 'damaged-files')!.count).toBe(2)
    // No file name, folder or computer path in the result.
    const text = JSON.stringify(out)
    expect(text).not.toContain(drive.partitions[1]!.mountPath!)
    expect(text).not.toContain('made-up')
  })

  it('a card with no handheld report: the clock is not asked, the save setting is unknown', async () => {
    const { drive, vault } = await allFaultsCard()
    await rm(join(drive.partitions[1]!.mountPath!, 'rk3326-studio', 'settings.conf'))
    const out = (await tool.actions.problems!(context(drive, vault), undefined)) as { items: { id: string; status: string; title: string }[]; notes: string[] }
    expect(out.items.some((i) => i.title === 'Clock')).toBe(false)
    expect(out.items.some((i) => i.title === 'Save settings' && i.status === 'unknown')).toBe(true)
    expect(out.notes.some((n) => /not in this list, because it was not asked/.test(n))).toBe(true)
  })

  it('refuses a drive that is not a card, before reading anything', async () => {
    const { drive, vault } = await allFaultsCard()
    const out = (await tool.actions.problems!(context({ ...drive, removable: false }, vault), undefined)) as { status: string }
    expect(out.status).toBe('unavailable')
  })

  it('says so when it was stopped, and reads nothing more', async () => {
    const { drive, vault } = await allFaultsCard()
    const controller = new AbortController()
    controller.abort()
    const out = (await tool.actions.problems!(context(drive, vault, controller.signal), undefined)) as { status: string }
    expect(out.status).toBe('stopped')
  })

  it('a report without an autosave number: save settings are unknown, never fine', async () => {
    const { drive, vault } = await allFaultsCard()
    await writeFile(join(drive.partitions[1]!.mountPath!, 'rk3326-studio', 'helper.json'), JSON.stringify({ format: 1 }))
    const out = (await tool.actions.problems!(context(drive, vault), undefined)) as { items: { title: string; status: string; short?: string }[]; ok: string[] }
    expect(out.items.some((i) => i.title === 'Save settings' && i.status === 'unknown')).toBe(true)
    expect(out.ok).not.toContain('Save settings')
  })

  it('a save setting of 60 seconds is fine; only 0 means saves only on closing', async () => {
    const { drive, vault } = await allFaultsCard()
    await writeFile(join(drive.partitions[1]!.mountPath!, 'rk3326-studio', 'helper.json'), JSON.stringify({ format: 1, autosave: 60 }))
    const out = (await tool.actions.problems!(context(drive, vault), undefined)) as { items: { title: string }[]; ok: string[] }
    expect(out.items.some((i) => i.title === 'Save settings')).toBe(false)
    expect(out.ok).toContain('Save settings')
  })
})
