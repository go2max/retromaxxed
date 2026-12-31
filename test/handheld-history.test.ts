import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listChanges, undoChange } from '../src/core/changes'
import { archiveCollectionList, readHandheld, saveCollectionList, saveSettings } from '../src/core/handheld'
import type { Drive } from '../src/core/types'

// Handheld writes (settings, collection lists) go through the change engine: one History entry each, with Undo that
// brings the file back byte for byte, or removes it when it was new. Undo after a later change is refused.
function drive(mount: string): Drive {
  return {
    id: 'card', name: 'Card', size: 16e9, bus: 'usb', removable: true, system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 15e9, mountPath: mount }]
  }
}
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')

let mount: string
beforeEach(() => {
  mount = mkdtempSync(join(tmpdir(), 'rk3326-handheld-history-'))
  mkdirSync(join(mount, 'rk3326-studio'), { recursive: true })
})
afterEach(() => rmSync(mount, { recursive: true, force: true }))

describe('handheld settings in History', () => {
  it('a save is one History entry, and Undo brings the old file back byte for byte', async () => {
    const path = join(mount, 'rk3326-studio', 'settings.conf')
    writeFileSync(path, 'format=1\nvolume=\nset.rewind=true\nmystery=1\n')
    const before = readFileSync(path)
    const now = await readHandheld(drive(mount))
    expect(await saveSettings(drive(mount), now.settings, now.version, { run_ahead: 'true' })).toEqual({ status: 'done' })
    const entries = await listChanges(drive(mount))
    expect(entries.length).toBe(1)
    expect(entries[0]!.title).toBe('Saved handheld settings')
    expect(await undoChange(drive(mount), entries[0]!.id, () => {})).toEqual({ status: 'done', files: 1 })
    expect(readFileSync(path).equals(before)).toBe(true)
  })

  it('when the settings file was new, Undo removes it', async () => {
    const path = join(mount, 'rk3326-studio', 'settings.conf')
    const now = await readHandheld(drive(mount))
    expect(await saveSettings(drive(mount), now.settings, now.version, { run_ahead: 'true' })).toEqual({ status: 'done' })
    expect(existsSync(path)).toBe(true)
    const [entry] = await listChanges(drive(mount))
    expect(await undoChange(drive(mount), entry!.id, () => {})).toEqual({ status: 'done', files: 1 })
    expect(existsSync(path)).toBe(false)
  })

  it('Undo after a later save to the same file is refused and does not overwrite the later save', async () => {
    const path = join(mount, 'rk3326-studio', 'settings.conf')
    const first = await readHandheld(drive(mount))
    expect(await saveSettings(drive(mount), first.settings, first.version, { run_ahead: 'true' })).toEqual({ status: 'done' })
    const second = await readHandheld(drive(mount))
    expect(await saveSettings(drive(mount), second.settings, second.version, { rewind: 'true' })).toEqual({ status: 'done' })
    const later = readFileSync(path)
    const [older, newer] = (await listChanges(drive(mount))).sort((a, b) => a.created.localeCompare(b.created))
    const outcome = await undoChange(drive(mount), older!.id, () => {})
    expect(outcome.status).toBe('partial')
    expect(readFileSync(path).equals(later)).toBe(true)
    expect(newer).toBeTruthy()
  })

  it('a change the handheld made to the file since is refused the same way', async () => {
    const path = join(mount, 'rk3326-studio', 'settings.conf')
    const now = await readHandheld(drive(mount))
    expect(await saveSettings(drive(mount), now.settings, now.version, { run_ahead: 'true' })).toEqual({ status: 'done' })
    writeFileSync(path, 'format=1\nset.run_ahead=false\n')
    const [entry] = await listChanges(drive(mount))
    const outcome = await undoChange(drive(mount), entry!.id, () => {})
    expect(outcome.status).toBe('partial')
    expect(readFileSync(path, 'utf8')).toBe('format=1\nset.run_ahead=false\n')
  })

  it('a save against a stale version is refused and writes nothing', async () => {
    const path = join(mount, 'rk3326-studio', 'settings.conf')
    writeFileSync(path, 'format=1\n')
    const now = await readHandheld(drive(mount))
    writeFileSync(path, 'format=1\nmystery=2\n')
    expect(await saveSettings(drive(mount), now.settings, now.version, { run_ahead: 'true' })).toEqual({ status: 'changed' })
    expect(await listChanges(drive(mount))).toEqual([])
  })
})

describe('handheld collections in History', () => {
  const body = (name: string) => `# RetroMaxxed collection. Plain lines; nothing here is run.\nformat=1\nname=${name}\ntag=-\n`

  it('a new list is one entry; Undo removes it', async () => {
    expect(await saveCollectionList(drive(mount), 'Walk list', body('Walk list'), null)).toEqual({ status: 'done' })
    const [entry] = await listChanges(drive(mount))
    expect(entry!.title).toBe('Saved collection: Walk list')
    expect(existsSync(join(mount, 'rk3326-studio', 'collections', 'Walk list.list'))).toBe(true)
    expect(await undoChange(drive(mount), entry!.id, () => {})).toEqual({ status: 'done', files: 1 })
    expect(existsSync(join(mount, 'rk3326-studio', 'collections', 'Walk list.list'))).toBe(false)
  })

  it('a removed list is one entry; Undo brings it back byte for byte', async () => {
    const file = join(mount, 'rk3326-studio', 'collections', 'Walk list.list')
    mkdirSync(join(mount, 'rk3326-studio', 'collections'), { recursive: true })
    writeFileSync(file, body('Walk list'))
    const before = readFileSync(file)
    const version = sha(before)
    expect(await archiveCollectionList(drive(mount), 'Walk list', version)).toEqual({ status: 'done' })
    expect(existsSync(file)).toBe(false)
    const [entry] = await listChanges(drive(mount))
    expect(entry!.title).toBe('Removed collection: Walk list')
    expect(await undoChange(drive(mount), entry!.id, () => {})).toEqual({ status: 'done', files: 1 })
    expect(readFileSync(file).equals(before)).toBe(true)
  })

  it('a list saved again with a stale version is refused and nothing is written', async () => {
    expect(await saveCollectionList(drive(mount), 'Walk list', body('Walk list'), null)).toEqual({ status: 'done' })
    expect(await saveCollectionList(drive(mount), 'Walk list', body('Other'), null)).toEqual({ status: 'changed' })
    expect(readFileSync(join(mount, 'rk3326-studio', 'collections', 'Walk list.list'), 'utf8')).toBe(body('Walk list'))
  })
})
