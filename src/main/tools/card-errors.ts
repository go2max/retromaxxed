/**
 * Check the card for errors, then the steps after it. The check only reads: see src/core/card-errors.ts for the
 * checkers and their exit codes. Nothing here repairs the card; see src/core/card-repair.ts for the backup gate.
 * The window sends a partition's position in the list, never a path or device name.
 */
import { checkBackup, createBackup } from '../../core/backup'
import { checkPartition, listCheckable, MAC_NOTE, realDeps } from '../../core/card-errors'
import { compareWithBackup, recordFileOf, repairGate, repairSteps, saveCheck } from '../../core/card-repair'
import { fingerprintOf } from '../../core/save-vault'
import { checkDrive } from '../../core/safety'
import type { MainTool } from '../../core/tool-types'

function partitionAt(drive: { partitions: { label: string | null; filesystem: string | null; size: number | null }[] }, index: number) {
  return Number.isSafeInteger(index) ? drive.partitions[index] : undefined
}

export const tool: MainTool = {
  id: 'card-errors',
  actions: {
    /** The card's FAT32 and exFAT partitions. Empty when the card is refused. */
    async list(context) {
      const refused = checkDrive(context.drive)
      const unavailable = process.platform === 'darwin' ? MAC_NOTE : null
      return {
        platform: process.platform,
        refusal: refused.ok ? null : refused.reason,
        unavailable,
        partitions: refused.ok && !unavailable ? listCheckable(context.drive, process.platform) : []
      }
    },
    /**
     * Runs the read-only check on one partition, then saves what it said. When errors are found, the time is kept, so
     * the backup gate asks for a backup made after it. If the result can't be saved, the answer is "could not check".
     * Holds the app's busy flag, so nothing writes to the card meanwhile.
     */
    async check(context, args) {
      const raw = typeof args === 'object' && args !== null ? (args as { partition?: unknown }).partition : undefined
      const index = typeof raw === 'number' ? raw : -1
      const result = await context.change(() => checkPartition(context.drive, index, realDeps(), context.signal))
      const fp = fingerprintOf(context.drive)
      const partition = partitionAt(context.drive, index)
      const steps = result.answer === 'errors-found' && partition ? repairSteps(process.platform, partition) : []
      if (fp === null) return { ...result, steps, recorded: false }
      const saved = await saveCheck(recordFileOf(context.vault), fp, { answer: result.answer, output: result.output, when: new Date() })
      if (!saved) {
        return {
          ...result,
          answer: 'could-not-check' as const,
          message:
            "Could not check. This app couldn't save the result, so no backup can be matched to it. Check again once the card is free.",
          command: null,
          steps: [],
          recorded: false
        }
      }
      return { ...result, steps, recorded: true }
    },
    /** Whether the steps after a backup may open, and which backup opened them. Reads only. */
    async gate(context) {
      if (!checkDrive(context.drive).ok) return { open: false, foundAt: null, reason: 'This card is not checked: see the card check above.' }
      return repairGate(context.drive, context.vault, recordFileOf(context.vault))
    },
    /** Makes a backup of this card now, then checks it with the #19 check. Writes only to the backup folder. */
    async backup(context) {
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
    async compare(context) {
      if (!checkDrive(context.drive).ok) return { status: 'refused', reason: 'This card is not checked: see the card check above.' }
      const gate = await repairGate(context.drive, context.vault, recordFileOf(context.vault))
      if (!gate.open) return { status: 'refused', reason: gate.reason }
      return compareWithBackup(context.drive, context.vault, gate.backup.name, context.signal)
    }
  }
}
