/**
 * Asks Safe Files about one file before it is copied (#362). Used by Add games and PortMaster. Never throws: if the
 * list can't be saved, the file says "Not checked" and nothing is blocked by a broken check.
 * `warned` is set only when scanners warned, so the caller can offer "Copy anyway" where that is allowed.
 */
import { safetyFor } from '../core/safe-check'
import type { FileKind } from '../core/safe-files'
import { safeFilesService } from './safe-files-ipc'

export interface GateAnswer {
  block: string | null
  note: string | null
  warned: { warnings: number; scanners: number } | null
}

export async function gateFile(sha256: string, kind: FileKind): Promise<GateAnswer> {
  try {
    const out = await safeFilesService().check(sha256, kind, { waitAtLimit: false })
    const words = safetyFor(out.verdict, kind)
    const warned = out.verdict.kind === 'warned' ? { warnings: out.verdict.warnings, scanners: out.verdict.scanners } : null
    return { ...words, warned }
  } catch {
    return { block: null, note: 'Not checked: Safe Files could not save its answer. Nothing was blocked.', warned: null }
  }
}
