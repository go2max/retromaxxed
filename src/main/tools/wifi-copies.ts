/**
 * Copies made over Wi-Fi, with no card in (the Tools page and the start page list them). Two actions:
 *   list      what the computer keeps, by name, day and size. Reads only.
 *   saveOut   writes one copy to a file the person names in a save dialog. The file is always new: an existing file is
 *             never written over, and a partly written file is removed (this action made it).
 * Names come from the handheld, so they are shown as plain text only, and never become a path on this computer.
 * This tool has no card (see MainTool.cardless), so it never changes one.
 */
import { open, readFile, unlink } from 'node:fs/promises'
import { plainTitle } from '../../core/handheld-copies'
import { allWifiVersions, readWifiStore, WIFI_DAMAGED_TEXT } from '../../core/wifi-copies'
import { readObject } from '../../core/save-vault'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'

const ID = /^wifi-\d{8}-\d{6}-[0-9a-f]{6}$/

/** A file name for the save dialog, from a name the handheld gave: no separators or control characters, short. */
export function safeFileName(rel: string): string {
  const base = rel.split('/').pop() ?? 'save'
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').replace(/^\.+/, '').trim()
  return (clean === '' ? 'save' : clean).slice(0, 120)
}

/** The save dialog's extension for a copy: the name's own ending, without the dot. */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  return /^[a-z0-9]{1,12}$/.test(ext) ? ext : 'sav'
}

export const list: ToolAction = async (context: ToolContext) => {
  const store = await readWifiStore(context.vault)
  if (store.state === 'damaged') return { status: 'damaged', message: WIFI_DAMAGED_TEXT, copies: [] }
  if (store.state === 'none') return { status: 'none', message: '', copies: [] }
  const copies = allWifiVersions(store.index).map((v) => ({
    id: v.versionId,
    title: `${v.root.replace(/^\//, '')}/${plainTitle(v.rel)}`,
    seen: v.seen,
    bytes: v.bytes
  }))
  return { status: 'ok', message: '', copies }
}

export const saveOut: ToolAction = async (context: ToolContext, args: unknown) => {
  const id = typeof args === 'object' && args !== null ? (args as { id?: unknown }).id : undefined
  if (typeof id !== 'string' || !ID.test(id)) return { status: 'refused', message: 'That copy is not in the list. Nothing was saved.' }
  const store = await readWifiStore(context.vault)
  if (store.state !== 'ok') return { status: 'damaged', message: store.state === 'damaged' ? WIFI_DAMAGED_TEXT : 'There are no copies made over Wi-Fi on this computer.' }
  const version = allWifiVersions(store.index).find((v) => v.versionId === id)
  if (!version) return { status: 'refused', message: 'That copy is not in the list. Nothing was saved.' }
  const data = await readObject(store.folder, version.sha256)
  if (data === null) return { status: 'damaged', message: 'This copy is damaged, so it was not saved. Choose another copy.' }

  const name = safeFileName(version.rel)
  const chosen = await context.askSave(name, [extensionOf(name)])
  if (chosen === null) return { status: 'cancelled', message: '' }

  // A new file only: "wx" fails when a file is already there, so nothing is written over it.
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(chosen, 'wx')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return { status: 'exists', message: 'A file with that name is already there. Nothing was changed. Choose a new name.' }
    return { status: 'failed', message: 'The file could not be made here. Nothing was saved.' }
  }
  try {
    await handle.writeFile(data)
    await handle.sync()
  } catch {
    await handle.close().catch(() => {})
    await unlink(chosen).catch(() => {})
    return { status: 'failed', message: 'The file could not be written in full, so it was removed. Nothing else was changed.' }
  }
  await handle.close()
  const back = await readFile(chosen).catch(() => null)
  if (back === null || !back.equals(data)) {
    await unlink(chosen).catch(() => {})
    return { status: 'failed', message: 'The file did not check out after writing, so it was removed.' }
  }
  return { status: 'saved', message: `Saved ${name}.`, name }
}

export const tool: MainTool = {
  id: 'wifi-copies',
  cardless: true,
  actions: { list, saveOut }
}
