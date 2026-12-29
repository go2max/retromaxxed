import { app } from 'electron'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkBackup, createBackup } from '../../core/backup'
import { saveCheckRecord } from '../../core/backup-checks'
import { readTicks, reportText, runCheckUp, type BackupMade, type SpeedMade } from '../../core/check-up'
import { checkDrive } from '../../core/safety'
import { checkCardHealth, MANY_DAMAGED, nodeHealthSource, type HealthResult } from '../../core/card-scan'
import * as fsp from 'node:fs/promises'
import { fingerprintOf } from '../../core/save-vault'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'
import type { Drive } from '../../core/types'
import { tool as speedTool } from './card-speed'

/*
 * The New Device Check-Up. The window sends action names, ids, ticks and a preview token only; no paths go either way.
 * The check itself only reads. Two steps can change something, and both are asked for by the person in this check:
 * - backup: copies the card's files to this computer (never to the card), then checks that copy with the #19 check.
 * - speed: runs the card-speed tool's own preview and start, so its preview, agreement and clean-up apply here too.
 * What they found is kept here, in memory, for this one card, so the report can include it. Cards share a backup folder,
 * so the card itself (its id and its fingerprint) is the key.
 */

interface Session {
  card: string
  backup?: BackupMade
  speed?: SpeedMade
}

/** Only the last check is kept. Starting a new check clears it. */
let session: Session | null = null

/** Which card this is. A different card in the same reader has another fingerprint. */
function cardKey(drive: Drive): string {
  return `${drive.id}|${fingerprintOf(drive) ?? ''}`
}

function madeFor(drive: Drive): { backup?: BackupMade; speed?: SpeedMade } {
  if (!session || session.card !== cardKey(drive)) return {}
  return { backup: session.backup, speed: session.speed }
}

function keep(drive: Drive): Session {
  const card = cardKey(drive)
  if (!session || session.card !== card) session = { card }
  return session
}

function read(context: ToolContext) {
  return runCheckUp({
    drive: context.drive,
    vault: context.vault,
    signal: context.signal,
    progress: context.progress,
    made: madeFor(context.drive)
  })
}

/** Starts a new check: clears what an earlier one made, then reads the card. */
const run: ToolAction = (context) => {
  session = null
  return read(context)
}

/** Reads the card again, keeping the backup and quick test already made in this check. */
const look: ToolAction = (context) => read(context)

/** Copies the card's files to this computer, then checks the copy. Writes only inside the computer's folder for this card. */
const backup: ToolAction = async (context) => {
  if (!checkDrive(context.drive).ok) return { kind: 'failed', reason: 'other' }
  const outcome = await context.change(() =>
    createBackup(context.drive, context.vault, (p) => context.progress(p.done, p.total))
  )
  let made: BackupMade
  if (outcome.status === 'nothing') made = { kind: 'nothing' }
  else if (outcome.status === 'failed') made = { kind: 'failed', reason: outcome.reason }
  else {
    // The same #19 check the Backup tab uses. Its result is saved in the same record file.
    const check = await checkBackup(context.vault, outcome.name, { signal: context.signal }).catch(() => ({ status: 'missing' as const }))
    if (check.status === 'good' || check.status === 'damaged' || check.status === 'no-record') {
      const file = join(app.getPath('userData'), context.drive.id === 'sample' ? 'backup-checks-sample.json' : 'backup-checks.json')
      await saveCheckRecord(file, { name: outcome.name, checkedAt: new Date().toISOString(), status: check.status }).catch(() => {})
    }
    made = {
      kind: outcome.status === 'incomplete' ? 'incomplete' : 'checked',
      files: outcome.files,
      check: check.status
    }
  }
  keep(context.drive).backup = made
  return made
}

/** Says what the quick test would write, and whether an earlier test's files are still on the card. Writes nothing. */
const speedPreview: ToolAction = async (context) => {
  const left = (await speedTool.actions.status!(context, undefined)) as { leftovers: unknown[] }
  if (left.leftovers.length > 0) {
    return { status: 'refused', reason: 'Remove the files of an earlier test on the Tools tab first.' }
  }
  return speedTool.actions.preview!(context, undefined)
}

/** Runs the quick test. It needs a preview token from speedPreview; the card-speed tool checks it. */
const speedStart: ToolAction = async (context, args) => {
  const result = (await speedTool.actions.start!(context, args)) as Record<string, unknown>
  const made = summarise(result)
  if (made) keep(context.drive).speed = made
  // The same words the card-speed tool gives its own window: numbers, words and counts only.
  return result
}

/** Keeps only the numbers and words the report needs. A refusal is not a test, so it gives nothing. */
function summarise(result: Record<string, unknown>): SpeedMade | null {
  const leftover = typeof result.leftoverCount === 'number' ? result.leftoverCount : 0
  if (result.status === 'done') {
    return {
      kind: 'done',
      testMegabytes: Number(result.testMegabytes),
      writeMBps: Number(result.writeMBps),
      readMBps: typeof result.readMBps === 'number' ? result.readMBps : null,
      leftover
    }
  }
  if (result.status === 'mismatch') return { kind: 'mismatch', leftover }
  if (result.status === 'stopped') return { kind: 'stopped', reason: String(result.reason), leftover }
  return null
}

/** Asks where to save first, then checks the card again so the report matches what is there now. Writes only the chosen text file. */
const save: ToolAction = async (context, args) => {
  const ticks = readTicks((args as { ticks?: unknown } | null)?.ticks)
  const path = await context.askSave('card-check-up.txt', ['txt'])
  if (!path) return { status: 'cancelled' }
  const result = await runCheckUp({
    drive: context.drive,
    vault: context.vault,
    signal: context.signal,
    progress: context.progress,
    made: madeFor(context.drive)
  })
  await writeFile(path, reportText(result, { ticks, now: new Date() }), 'utf8')
  return { status: 'saved' }
}

/** Looks over every mounted partition for damaged files. Read only. Returns partition names and folder paths inside them, never computer paths. */
const damaged: ToolAction = async (context) => {
  if (!checkDrive(context.drive).ok) return { status: 'unavailable' }
  const parts = context.drive.partitions.filter((p) => p.mountPath)
  if (parts.length === 0) return { status: 'unavailable' }
  const source = nodeHealthSource(fsp)
  const sections: { label: string; result: HealthResult }[] = []
  for (const part of parts) {
    const result = await checkCardHealth(source, part.mountPath!, {
      signal: context.signal,
      progress: (done) => context.progress(done, 0)
    })
    sections.push({ label: part.realLabel ?? part.label ?? 'Partition', result })
    if (context.signal?.aborted) break
  }
  const findings = sections.flatMap((s) => s.result.findings.map((f) => ({ partition: s.label, ...f })))
  const order = (a: { severity: string; cutOff?: boolean; path: string }, b: typeof a) => {
    if (a.severity !== b.severity) return a.severity === 'damaged' ? -1 : 1
    if (!!a.cutOff !== !!b.cutOff) return a.cutOff ? -1 : 1
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
  }
  findings.sort(order)
  const damagedCount = findings.filter((f) => f.severity === 'damaged').length
  return {
    status: 'done',
    checked: sections.reduce((n, s) => n + s.result.checked, 0),
    stopped: sections.some((s) => s.result.stopped),
    cancelled: context.signal?.aborted === true,
    couldNotRead: sections.flatMap((s) => s.result.couldNotRead.map((path) => ({ partition: s.label, path }))),
    findings,
    many: damagedCount >= MANY_DAMAGED,
    manyAdvice: damagedCount >= MANY_DAMAGED
      ? 'Many files on this card are damaged. Back up what is on it first. Install nothing more on this card. Use a new card for anything else. Damaged files on a card do not on their own prove the card is worn out or fake.'
      : null
  }
}

export const tool: MainTool = {
  id: 'check-up',
  actions: { run, look, backup, speedPreview, speedStart, save, damaged }
}
