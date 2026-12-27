import { app } from 'electron'
import {
  checkCard,
  findLeftovers,
  fileStore,
  formatMB,
  isSpeedId,
  makeNames,
  MB,
  nodeSpeedFiles,
  planTestSize,
  previewTokens,
  removeLeftover,
  runSpeedCheck,
  SMALL_FILE_COUNT,
  type SpeedOutcome
} from '../../core/card-speed'
import { checkDrive } from '../../core/safety'
import { gamesPartitions } from '../../core/scan'
import type { MainTool, ToolContext } from '../../core/tool-types'

/*
 * The card-speed tool. The window sends action names, ids and a preview token only. Paths stay in this process.
 * Every write happens inside context.change, after a preview the person has seen, and is recorded in the ledger.
 */

const files = nodeSpeedFiles()
const tokens = previewTokens()

/** Folders on this computer. A card that is, or sits inside, one of these is refused. */
function computerFolders(): string[] {
  return [app.getPath('home'), app.getPath('documents'), app.getPath('desktop'), app.getPath('downloads')]
}

/** The games part of the card, open on this computer, or null. Only read. */
function gamesMount(context: ToolContext): string | null {
  return gamesPartitions(context.drive)[0]?.mountPath ?? null
}

function refused(reason: string) {
  return { status: 'refused' as const, reason }
}

export const tool: MainTool = {
  id: 'card-speed',
  actions: {
    /** Test files a stopped run left on this card. Only the names saved on this computer are offered. */
    async status(context) {
      if (!checkDrive(context.drive).ok || context.drive.id === 'sample') return { leftovers: [] }
      const mount = gamesMount(context)
      if (!mount) return { leftovers: [] }
      const runs = await fileStore(context.vault).load().catch(() => [])
      const found = await findLeftovers(runs, mount, files)
      return {
        leftovers: found.map((run) => ({ id: run.id, megabytes: Math.round(run.bytes / MB), files: run.names.length }))
      }
    },

    /** Says what the test would write. Writes nothing. */
    async preview(context) {
      const check = await checkCard({ drive: context.drive, computerFolders: computerFolders(), files })
      if (!check.ok) return refused(check.reason)
      const free = await files.freeBytes(check.mount)
      const plan = planTestSize(free)
      if (!plan.ok) return refused(plan.reason)
      return {
        status: 'ready' as const,
        previewId: tokens.issue(plan.bytes),
        testMegabytes: Math.round(plan.bytes / MB),
        smallFiles: SMALL_FILE_COUNT,
        freeMegabytes: Math.round(free / MB),
        freeAfterMegabytes: Math.round((free - plan.bytes) / MB),
        readSkipsCache: files.canSkipCache
      }
    },

    /** Runs the test. Needs a preview token from this session; a size can't be sent. */
    async start(context, args) {
      const bytes = tokens.take((args as { previewId?: unknown } | null)?.previewId)
      if (bytes === null) return refused('Look at what the test will do first, then start it.')
      const check = await checkCard({ drive: context.drive, computerFolders: computerFolders(), files })
      if (!check.ok) return refused(check.reason)
      const plan = planTestSize(await files.freeBytes(check.mount))
      if (!plan.ok) return refused(plan.reason)
      if (plan.bytes !== bytes) return refused('The free space on the card has changed. Look at the test again before starting it.')

      const outcome: SpeedOutcome = await context.change(() =>
        runSpeedCheck({
          mount: check.mount,
          bytes,
          files,
          store: fileStore(context.vault),
          signal: context.signal,
          progress: (done, total) => context.progress(done, total),
          names: makeNames()
        })
      )
      if (outcome.status !== 'stopped' || outcome.phase !== 'setup') {
        await context.record({
          action: 'speed-test',
          title: 'Card speed test',
          items: [],
          result: outcome.status === 'done' && outcome.leftover.length === 0 ? 'done' : outcome.status === 'done' ? 'partly' : 'failed',
          reason: ledgerReason(outcome, bytes)
        })
      }
      return toWindow(outcome)
    },

    /** Removes the exact names a stopped run saved. Refused when that run's folder is not on this card. */
    async removeLeftover(context, args) {
      const id = (args as { id?: unknown } | null)?.id
      if (!isSpeedId(id)) return refused('That test is not one this app can remove.')
      const mount = gamesMount(context)
      if (!mount || !checkDrive(context.drive).ok) return refused('The card is not open on this computer.')
      const store = fileStore(context.vault)
      const runs = await store.load()
      const run = runs.find((r) => r.id === id)
      if (!run || (await findLeftovers([run], mount, files)).length !== 1) {
        return refused('That test is not on this card.')
      }
      const result = await context.change(() => removeLeftover(run, mount, files))
      if (result.complete) await store.save(runs.filter((r) => r.id !== id))
      if (result.removed > 0) {
        await context.record({
          action: 'speed-test',
          title: 'Removed files left by a stopped speed test',
          items: [],
          result: result.complete ? 'done' : 'partly'
        })
      }
      return { complete: result.complete, removed: result.removed, kept: result.kept.length }
    }
  }
}

/** The ledger line in plain words. Never a result about the card's quality. */
function ledgerReason(outcome: SpeedOutcome, bytes: number): string {
  if (outcome.status === 'done') {
    const read = outcome.readMBps === null ? 'read speed not measured' : 'read speed measured'
    return `Wrote and read back ${formatMB(bytes)}; ${read}. Temporary files removed.`
  }
  if (outcome.status === 'mismatch') return 'Read-back data did not match what was written.'
  return `Stopped (${outcome.reason}). Temporary files removed where possible.`
}

/** The only shape the window gets: numbers, words and counts. No paths, no names beyond the ids it already has. */
function toWindow(outcome: SpeedOutcome) {
  if (outcome.status === 'done') {
    return {
      status: 'done' as const,
      testMegabytes: Math.round(outcome.bytes / MB),
      writeMBps: outcome.writeMBps,
      readMBps: outcome.readMBps,
      readMode: outcome.readMode,
      small: outcome.small,
      leftoverCount: outcome.leftover.length
    }
  }
  if (outcome.status === 'mismatch') {
    return {
      status: 'mismatch' as const,
      reason: outcome.reason,
      firstBadMegabytes: Math.round(outcome.firstBadAt / MB),
      badChunks: outcome.badChunks,
      chunks: outcome.chunks,
      leftoverCount: outcome.leftover.length
    }
  }
  return { status: 'stopped' as const, reason: outcome.reason, phase: outcome.phase, leftoverCount: outcome.leftover.length }
}
