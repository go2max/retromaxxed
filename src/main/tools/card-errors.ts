/**
 * Check the card for errors, then the steps after it. The check only reads: see src/core/card-errors.ts for the
 * checkers and their exit codes. Nothing here repairs the card; see src/core/card-repair.ts for the backup gate.
 * The window sends a partition's position in the list, never a path or device name.
 *
 * On macOS there is no check. The same steps open on a backup made in the last 24 hours instead (see macGateStart).
 * actionsFor takes the platform, so tests can run the macOS path on any computer.
 */
import { checkBackup, createBackup } from '../../core/backup'
import { checkPartition, listCheckable, MAC_NOTE, realDeps } from '../../core/card-errors'
import {
  compareWithBackup,
  macGateStart,
  recordFileOf,
  repairGate,
  repairSteps,
  saveCheck,
  withSaveFailure
} from '../../core/card-repair'
import { fingerprintOf } from '../../core/save-vault'
import { checkDrive } from '../../core/safety'
import type { MainTool, ToolContext } from '../../core/tool-types'
import type { Drive, Partition } from '../../core/types'
import { recordCheckResult } from './card-health'

function partitionAt(drive: Drive, index: number): Partition | undefined {
  return Number.isSafeInteger(index) ? drive.partitions[index] : undefined
}

function gateFor(platform: NodeJS.Platform, drive: Drive, vault: string) {
  const start = platform === 'darwin' ? macGateStart(new Date()) : undefined
  return repairGate(drive, vault, recordFileOf(vault), start)
}

export function actionsFor(platform: NodeJS.Platform): MainTool['actions'] {
  return {
    /** The card's FAT32 and exFAT partitions. Empty when the card is refused. */
    async list(context: ToolContext) {
      const refused = checkDrive(context.drive)
      return {
        platform,
        refusal: refused.ok ? null : refused.reason,
        unavailable: platform === 'darwin' ? MAC_NOTE : null,
        partitions: refused.ok ? listCheckable(context.drive, platform) : []
      }
    },
    /**
     * Runs the read-only check on one partition, then saves what it said. When errors are found, the time is kept, so
     * the backup gate asks for a backup made after it. A result that can't be saved keeps its answer; see withSaveFailure.
     * Holds the app's busy flag, so nothing writes to the card meanwhile.
     */
    async check(context: ToolContext, args: unknown) {
      const raw = typeof args === 'object' && args !== null ? (args as { partition?: unknown }).partition : undefined
      const index = typeof raw === 'number' ? raw : -1
      const began = Date.now()
      const result = await context.change(() => checkPartition(context.drive, index, realDeps(), context.signal))
      const partition = partitionAt(context.drive, index)
      await recordCheckResult(context.drive, result, listCheckable(context.drive, platform).find((p) => p.index === index)?.filesystem ?? 'this partition', began)
      const steps = result.answer === 'errors-found' && partition ? repairSteps(platform, partition) : []
      const fp = fingerprintOf(context.drive)
      const saved =
        fp === null
          ? false
          : await saveCheck(recordFileOf(context.vault), fp, { answer: result.answer, output: result.output, when: new Date() })
      return withSaveFailure({ ...result, steps }, saved)
    },
    /** The steps for one partition, for the macOS path, which has no check result to carry them. */
    async steps(context: ToolContext, args: unknown) {
      const raw = typeof args === 'object' && args !== null ? (args as { partition?: unknown }).partition : undefined
      const partition = typeof raw === 'number' ? partitionAt(context.drive, raw) : undefined
      if (!partition || !checkDrive(context.drive).ok) return []
      return repairSteps(platform, partition)
    },
    /** Whether the steps after a backup may open, and which backup opened them. Reads only. */
    async gate(context: ToolContext) {
      if (!checkDrive(context.drive).ok) return { open: false, foundAt: null, reason: 'This card is not checked: see the card check above.' }
      return gateFor(platform, context.drive, context.vault)
    },
    /** Makes a backup of this card now, then checks it with the #19 check. Writes only to the backup folder. */
    async backup(context: ToolContext) {
      if (!checkDrive(context.drive).ok) return { status: 'failed', reason: 'other' }
      const outcome = await context.change(() =>
        createBackup(context.drive, context.vault, (p) => context.progress(p.done, p.total))
      )
      if (outcome.status === 'nothing') return { status: 'nothing' }
      if (outcome.status === 'failed') return { status: 'failed', reason: outcome.reason }
      const check = await checkBackup(context.vault, outcome.name, { signal: context.signal }).catch(() => ({ status: 'missing' as const }))
      return { status: outcome.status, name: outcome.name, files: outcome.files, check: check.status }
    },
    /** Compares the card with the backup the gate accepts. Reads only; the backup is never chosen by the window. */
    async compare(context: ToolContext) {
      if (!checkDrive(context.drive).ok) return { status: 'refused', reason: 'This card is not checked: see the card check above.' }
      const gate = await gateFor(platform, context.drive, context.vault)
      if (!gate.open) return { status: 'refused', reason: gate.reason }
      return compareWithBackup(context.drive, context.vault, gate.backup.name, context.signal)
    }
  }
}

export const tool: MainTool = {
  id: 'card-errors',
  actions: actionsFor(process.platform)
}
