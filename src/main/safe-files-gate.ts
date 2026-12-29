/**
 * Asks Safe Files about one file before it is copied (#362). Used by Add games and PortMaster. Never throws: if the
 * list can't be saved, the file says "Not checked" and nothing is blocked by a broken check.
 */
import { safetyFor } from '../core/safe-check'
import type { FileKind } from '../core/safe-files'
import { safeFilesService } from './safe-files-ipc'

export async function gateFile(sha256: string, kind: FileKind): Promise<{ block: string | null; note: string | null }> {
  try {
    const out = await safeFilesService().check(sha256, kind, { waitAtLimit: false })
    return safetyFor(out.verdict, kind)
  } catch {
    return { block: null, note: 'Not checked: Safe Files could not save its answer. Nothing was blocked.' }
  }
}
