import { app } from 'electron'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { applyPlan, planArchive, undoChange } from '../../core/changes'
import { checkCardGames, MAX_CARD_GAMES, type CardGameRow } from '../../core/game-complete-card'
import { listGamesIn } from '../../core/listing'
import { gamesPartitions, withGamesPartition } from '../../core/scan'
import type { ChangePlan } from '../../core/types'
import { checkBackup, createBackup } from '../../core/backup'
import { saveCheckRecord } from '../../core/backup-checks'
import { readTicks, reportText, runCheckUp, type BackupMade, type SpeedMade } from '../../core/check-up'
import { checkDrive } from '../../core/safety'
import { refreshCardFiles } from '../write-gate'
import { checkCardHealth, MANY_DAMAGED, nodeHealthSource, type HealthResult } from '../../core/card-scan'
import { buildProblemList } from '../../core/card-problems'
import { readHandheldReport } from '../../core/handheld'
import { computerZone, knownZones } from '../../core/clock-match'
import { gatherSpaceSaver, summariseSpaceSaver } from '../../core/space-saver'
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

/** The last check per card. Starting a new check on a card clears only that card's. */
const sessions = new Map<string, Session>()

/** Which card this is. A different card in the same reader has another fingerprint. */
function cardKey(drive: Drive): string {
  return `${drive.id}|${fingerprintOf(drive) ?? ''}`
}

function madeFor(drive: Drive): { backup?: BackupMade; speed?: SpeedMade } {
  const session = sessions.get(cardKey(drive))
  if (!session || session.card !== cardKey(drive)) return {}
  return { backup: session.backup, speed: session.speed }
}

function keep(drive: Drive): Session {
  const card = cardKey(drive)
  const current = sessions.get(card)
  if (current && current.card === card) return current
  const fresh: Session = { card }
  sessions.set(card, fresh)
  return fresh
}

async function read(context: ToolContext) {
  // The file-list check runs first and is kept for this session, so a change after the check uses the same answer.
  const cardFiles = await refreshCardFiles(context.drive, context.vault)
  return runCheckUp({
    drive: context.drive,
    vault: context.vault,
    signal: context.signal,
    progress: context.progress,
    made: madeFor(context.drive),
    cardFiles
  })
}

/** Starts a new check: clears what an earlier one made, then reads the card. */
const run: ToolAction = (context) => {
  sessions.delete(cardKey(context.drive))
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

/*
 * One list of the card's problems, worst first (#356). It gathers the results of the checks that already exist and
 * hands them to core/card-problems.ts. It reads only; it never writes to the card.
 */
const problems: ToolAction = async (context) => {
  if (!checkDrive(context.drive).ok) return { status: 'unavailable' }
  if (context.signal?.aborted) return { status: 'stopped' }
  // The exFAT file-list check: null when it could not run at all (shown as unknown, never as fine).
  const partitions = await refreshCardFiles(context.drive, context.vault).catch(() => null)
  const source = nodeHealthSource(fsp)
  const sections: HealthResult[] = []
  let failed = false
  for (const part of context.drive.partitions.filter((p) => p.mountPath)) {
    try {
      sections.push(await checkCardHealth(source, part.mountPath!, { signal: context.signal, progress: (done) => context.progress(done, 0) }))
    } catch {
      failed = true
    }
    if (context.signal?.aborted) return { status: 'stopped' }
  }
  const health: HealthResult | null = failed || sections.length === 0 ? null : mergeHealth(sections)
  const space = summariseSpaceSaver(await gatherSpaceSaver(context.drive, context.signal))
  if (context.signal?.aborted) return { status: 'stopped' }
  // The handheld app's report on the card: the clock question and the save setting. No report: not asked (clock) or unknown (saves).
  const report = await readHandheldReport(context.drive)
  const clock = report
    ? { now: Date.now(), computer: computerZone(), known: knownZones(), setClock: report.setClock, cardZone: report.timeZone, helperOnCard: report.helperOnCard }
    : undefined
  const saves = report ? { savesOnClose: report.savesOnClose } : null
  const list = buildProblemList({ partitions, health, space, clock, saves })
  return { status: 'done', ...list }
}

/** Joins the partitions' damaged-file results into one. Counts and words only; paths stay inside the findings. */
function mergeHealth(parts: HealthResult[]): HealthResult {
  const findings = parts.flatMap((p) => p.findings)
  return {
    checked: parts.reduce((n, p) => n + p.checked, 0),
    couldNotRead: parts.flatMap((p) => p.couldNotRead),
    findings,
    stopped: parts.some((p) => p.stopped),
    stoppedBecause: parts.find((p) => p.stoppedBecause)?.stoppedBecause,
    many: findings.filter((f) => f.severity === 'damaged').length >= MANY_DAMAGED,
  }
}

/*
 * Games that are not whole. The check reads each game's file; the list of rows is kept here, and the window only
 * sends row numbers back. "Put aside" uses the same set-aside plan as the games list (changes.ts), so History can undo it.
 */
interface CompleteRun {
  card: string
  rows: CardGameRow[]
  /** Row number to the game's id inside the games partition. Never sent to the window. */
  ids: Map<number, string>
}
/** The last complete check per card. */
const lastCompleteFor = new Map<string, CompleteRun>()
const completePlans = new Map<string, { card: string; plan: ChangePlan }>()
/** The last set-aside per card, for this page's Undo. */
const lastAppliedFor = new Map<string, { card: string; changeId: string }>()
const MAX_PLANS = 5

/** The games partition's folder on the card, after the drive guard. Never sent to the window. */
async function gamesFolder(context: ToolContext): Promise<string | null> {
  const drive = await withGamesPartition(context.drive)
  const partition = gamesPartitions(drive)[0]
  return partition?.mountPath ?? null
}

/** Checks every game on the card. Read only. At most MAX_CARD_GAMES. Stops when asked. */
const completeCheck: ToolAction = async (context) => {
  if (!checkDrive(context.drive).ok) return { status: 'refused', reason: 'This card cannot be checked.' }
  const root = await gamesFolder(context)
  if (!root) return { status: 'refused', reason: 'No readable games partition was found on this card.' }
  const listing = await listGamesIn(root, { titles: false })
  const games = listing.games.map((g) => ({ id: g.id, consoleFolder: g.consoleFolder, fileName: g.fileName, bytes: g.bytes }))
  const result = await checkCardGames(root, games, {
    signal: context.signal,
    progress: (done, total) => context.progress(done, total)
  })
  const names = new Map(listing.games.map((g) => [g.id, { consoleName: g.consoleName }]))
  const ids = new Map<number, string>()
  for (const row of result.rows) ids.set(row.index, row.id)
  lastCompleteFor.set(cardKey(context.drive), { card: cardKey(context.drive), rows: result.rows, ids })
  const count = (verdict: string) => result.rows.filter((r) => r.verdict === verdict).length
  return {
    status: 'done',
    checked: result.checked,
    total: games.length,
    limited: result.limited,
    stopped: result.stopped,
    couldNotOpen: result.couldNotOpen,
    maxGames: MAX_CARD_GAMES,
    counts: { complete: count('complete'), incomplete: count('incomplete'), damaged: count('looks-damaged'), cannotTell: count('cannot-tell') },
    rows: result.rows.map((r) => ({
      index: r.index,
      fileName: r.fileName,
      consoleName: names.get(r.id)?.consoleName ?? r.consoleFolder,
      verdict: r.verdict,
      reason: r.reason,
      share: r.share,
      reinstall: r.reinstall
    }))
  }
}

/** Makes a set-aside plan for the incomplete games chosen by row number. Writes nothing. Ports are never set aside. */
const completePreview: ToolAction = async (context, args) => {
  const indexes = (args as { indexes?: unknown } | null)?.indexes
  if (!Array.isArray(indexes) || indexes.length > MAX_CARD_GAMES || !indexes.every((n) => Number.isInteger(n))) {
    return { status: 'refused', reason: 'Choose the games again.' }
  }
  const lastComplete = lastCompleteFor.get(cardKey(context.drive))
  if (!lastComplete || lastComplete.card !== cardKey(context.drive)) return { status: 'refused', reason: 'Check the games first.' }
  const picked = new Set(indexes as number[])
  const ids: string[] = []
  const skipped: string[] = []
  for (const row of lastComplete.rows) {
    if (!picked.has(row.index)) continue
    if (row.verdict !== 'incomplete') continue
    if (row.reinstall) {
      skipped.push(`${row.fileName} is a program that isn't complete. It is not set aside: install it again from its official file.`)
      continue
    }
    const id = lastComplete.ids.get(row.index)
    if (id) ids.push(id)
  }
  if (ids.length === 0) return { status: 'refused', reason: 'Nothing chosen is incomplete, so nothing was put aside.', skipped }
  const plan = await planArchive(context.drive, ids)
  if (plan.steps.length === 0) return { status: 'refused', reason: 'Nothing can be put aside now. Check the games again.', skipped: [...skipped, ...plan.skipped] }
  completePlans.set(plan.id, { card: cardKey(context.drive), plan })
  while (completePlans.size > MAX_PLANS) completePlans.delete(completePlans.keys().next().value!)
  return {
    status: 'ready',
    planId: plan.id,
    games: ids.length,
    files: plan.steps.length,
    bytes: plan.bytes,
    names: plan.steps.slice(0, 10).map((s) => s.from.slice(s.from.lastIndexOf('/') + 1)),
    skipped: [...skipped, ...plan.skipped],
    kept: 'Save data and memory cards are not touched. Each save stays where it is.'
  }
}

/** Puts the previewed games aside. One change, so History (and Undo here) can put every file back. */
const completeApply: ToolAction = async (context, args) => {
  const planId = (args as { planId?: unknown } | null)?.planId
  const stored = typeof planId === 'string' ? completePlans.get(planId) : undefined
  if (!stored || stored.card !== cardKey(context.drive)) return { status: 'refused', reason: 'Preview again first.' }
  completePlans.delete(planId as string)
  const outcome = await context.change(() => applyPlan(context.drive, stored.plan))
  if (outcome.status === 'done') {
    lastAppliedFor.set(cardKey(context.drive), { card: cardKey(context.drive), changeId: outcome.changeId })
    await context.record({
      action: 'set-aside',
      title: stored.plan.title,
      reason: 'Games that are not whole were put aside by the completeness check.',
      items: stored.plan.steps.slice(0, 200).map((step) => ({
        name: step.from.slice(step.from.lastIndexOf('/') + 1),
        from: step.from,
        to: step.to
      })),
      result: 'done',
      undo: 'Use Undo on the check-up page, or History.'
    })
  }
  return outcome
}

/** Puts back the last set-aside made from this check-up page. */
const completeUndo: ToolAction = async (context) => {
  const lastApplied = lastAppliedFor.get(cardKey(context.drive))
  if (!lastApplied || lastApplied.card !== cardKey(context.drive)) return { status: 'refused', reason: 'There is nothing to undo from this page.' }
  const changeId = lastApplied.changeId
  const outcome = await undoChange(context.drive, changeId)
  if (outcome.status === 'done') lastAppliedFor.delete(cardKey(context.drive))
  return outcome
}

export const tool: MainTool = {
  id: 'check-up',
  actions: { run, look, backup, speedPreview, speedStart, save, damaged, problems, completeCheck, completePreview, completeApply, completeUndo }
}
