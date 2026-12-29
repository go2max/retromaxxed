/**
 * Before any privileged helper starts on a Mac, the app opens the card's raw device once (read and write, nothing
 * is read or written). That is what makes macOS ask its question about removable volumes, before the password prompt.
 *
 * - EACCES, EBUSY or success: go on. (EACCES is expected: the helper inherits the permission.)
 * - EPERM: the person said no, or said no before (macOS does not ask twice). Don't start the helper.
 * - Any other error, any other system, or an id that is not a valid drive id: go on. The helper checks everything itself.
 *
 * The only file opened is rawDevicePath(id) for a drive id already chosen. Tests inject the open; they never open a device.
 */
import { open } from 'node:fs/promises'
import { isValidDriveId, rawDevicePath } from './guard'

export type CardAccess = 'ok' | 'not-permitted'

/** Opens a path read and write and returns a handle that can be closed. Tests inject this. */
export type RawOpen = (path: string) => Promise<{ close(): Promise<void> }>

const defaultRawOpen: RawOpen = (path) => open(path, 'r+')

function codeOf(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : undefined
}

export async function checkCardAccess(id: string, platform: NodeJS.Platform, rawOpen: RawOpen = defaultRawOpen): Promise<CardAccess> {
  if (platform !== 'darwin') return 'ok'
  if (!isValidDriveId(id, 'darwin')) return 'ok'
  try {
    const handle = await rawOpen(rawDevicePath(id, 'darwin'))
    await handle.close().catch(() => undefined)
    return 'ok'
  } catch (error) {
    return codeOf(error) === 'EPERM' ? 'not-permitted' : 'ok'
  }
}
