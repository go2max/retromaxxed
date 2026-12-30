/**
 * Card health history. The window shows each card's results over time and asks when a card's identity is unclear.
 * History lives in the app's data folder, never on the card. The window sends card numbers and words only.
 *
 * recordSpeedOutcome and recordCheckResult are called by the speed, card-errors and capacity tools after their
 * tests finish. They never throw and never change how a test runs.
 */
import { app } from 'electron'
import { join } from 'node:path'
import {
  addResult,
  answerPending,
  deleteCard,
  carryCandidates,
  carryHistory,
  dropCarry,
  keyFor,
  loadCard,
  markFormatted,
  nodeHealthStore,
  renameCard,
  middleWrite,
  splitLatest,
  warningForLine,
  warningsFor,
  type CardFile,
  type HealthKind,
  type HealthLine,
  type HealthStore,
  type Held
} from '../../core/card-health'
import type { CheckResult } from '../../core/card-errors'
import type { SpeedOutcome } from '../../core/card-speed'
import type { Judgement } from '../../core/card-capacity'
import { capacityOutcome } from '../../core/card-health'
import type { SetUpStep } from '../new-cards'
import { DIR as MY_CARDS_DIR } from '../my-cards-dir'
import { loadCards } from '../../core/my-cards'
import { countWords, secondsSince, speedChangeSentence } from '../../core/job-time'
import type { MainTool, ToolContext } from '../../core/tool-types'
import type { Drive } from '../../core/types'

/** The history folder in the app's data folder. Created when the first result is kept. */
export function healthStore(): HealthStore {
  return nodeHealthStore(join(app.getPath('userData'), 'card-health'))
}

/** Local date as YYYY-MM-DD, from the computer's clock. */
export function localDate(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

const readerOf = (drive: Drive): string | null => {
  const bus = drive.bus?.trim()
  return bus ? bus.slice(0, 60) : null
}

/**
 * The one way a finished job is kept in its card's history. Every job (speed test, check, capacity test, fill, format)
 * calls this when it ends, with what it found in plain words and how long it took. It never throws and never changes
 * how the job went: a failure to keep the result is ignored, because the job has already finished. A stopped job is
 * not passed here at all.
 */
export async function recordJob(
  drive: Drive,
  job: { kind: HealthKind; summary: string; error: boolean; seconds: number | null; writeMBps?: number | null; readMBps?: number | null }
): Promise<void> {
  try {
    await addResult(healthStore(), drive, {
      date: localDate(),
      kind: job.kind,
      error: job.error,
      summary: job.summary,
      reader: readerOf(drive),
      writeMBps: job.writeMBps ?? null,
      readMBps: job.readMBps ?? null,
      seconds: job.seconds
    })
  } catch {
    // The job has finished; a failure to keep its result must not change what the person sees from it.
  }
}

/** A speed test that finished. A stopped test has no result, so nothing is kept. */
export async function recordSpeedOutcome(drive: Drive, outcome: SpeedOutcome, startMs: number | null = null): Promise<void> {
  if (outcome.status === 'stopped') return
  const seconds = secondsSince(startMs)
  if (outcome.status === 'done') {
    await recordJob(drive, {
      kind: 'speed',
      error: false,
      summary:
        outcome.readMBps === null
          ? `Speed test: writing ${outcome.writeMBps.toFixed(1)} MB per second. Read speed not measured.`
          : `Speed test: writing ${outcome.writeMBps.toFixed(1)} MB per second, reading ${outcome.readMBps.toFixed(1)} MB per second.`,
      seconds,
      writeMBps: outcome.writeMBps,
      readMBps: outcome.readMBps
    })
  } else {
    await recordJob(drive, {
      kind: 'speed',
      error: true,
      summary: 'Speed test: the data read back did not match what was written.',
      seconds
    })
  }
}

/** The card-errors check. "Could not check" is not a result, so nothing is kept for it. */
export async function recordCheckResult(drive: Drive, result: CheckResult, filesystem: string, startMs: number | null = null): Promise<void> {
  if (result.answer === 'could-not-check') return
  const found = result.answer === 'errors-found'
  await recordJob(drive, {
    kind: 'check',
    error: found,
    summary: found ? `File system check on ${filesystem}: errors found.` : `File system check on ${filesystem}: no errors found.`,
    seconds: secondsSince(startMs)
  })
}

/** The capacity test's verify step. Anything other than a clean pass is an error the person should see. */
/** Called only for a finished verify. Stopped, not-finished and couldn't-check runs never reach here, so they keep no result. */
export async function recordCapacityJudgement(drive: Drive, judgement: Judgement, startMs: number | null = null): Promise<void> {
  const word = capacityOutcome(judgement.kind)
  await recordJob(drive, { kind: 'capacity', error: word.error, summary: word.summary, seconds: secondsSince(startMs) })
}

const SET_UP_STEP_WORDS: Record<SetUpStep['step'], string> = {
  'copy-old': 'Copy of the old card',
  'write-system': 'System card written',
  'write-games': 'Games card written',
  look: 'Look copied',
  measure: 'Speed measured'
}

const SET_UP_STATUS_WORDS: Record<string, string> = {
  done: 'finished',
  measured: 'finished',
  'not-available': 'not run (writing is off)',
  'not-measured': 'not measured'
}

/** One guided set-up step: its own line with time and result, then one line per problem it found. Never throws. */
export async function recordSetUpStep(step: SetUpStep): Promise<void> {
  const finished = step.status in SET_UP_STATUS_WORDS
  const status = SET_UP_STATUS_WORDS[step.status] ?? step.status.replace(/-/g, ' ')
  await recordJob(step.drive, {
    kind: 'setup',
    error: !finished && step.status !== 'not-available',
    summary: `Set-up: ${SET_UP_STEP_WORDS[step.step]}, ${status}.`,
    seconds: secondsSince(step.startedMs)
  })
  for (const problem of step.problems) {
    await recordJob(step.drive, { kind: 'problem', error: true, summary: problem, seconds: null })
  }
}

/** A card filled from a folder. Stopped or partly done fills say so; nothing about the card's quality. */
export async function recordFill(drive: Drive, done: boolean, copied: number, startMs: number | null): Promise<void> {
  await recordJob(drive, {
    kind: 'fill',
    error: !done,
    summary: done ? `Filled from a folder: ${copied} ${countWords(copied, 'file')} copied.` : `Filling from a folder did not finish. ${countWords(copied, 'file')} copied so far.`,
    seconds: secondsSince(startMs)
  })
}

/** A card made ready for games (format). The history is kept under the card as it was before the format. */
export async function recordFormat(drive: Drive, ready: boolean, startMs: number | null): Promise<void> {
  await recordJob(drive, {
    kind: 'format',
    error: !ready,
    summary: ready ? 'Card made ready for games.' : 'Making the card ready for games did not finish.',
    seconds: secondsSince(startMs)
  })
  // A finished format may change the card's fingerprint. Leave a note so the app can ask once whether it is the same card.
  if (ready) await markFormatted(healthStore(), drive, localDate()).catch(() => false)
}

// ---- The window's view. Numbers and words only. ----

function rowOf(line: HealthLine) {
  return {
    date: line.date,
    kind: line.kind,
    summary: line.summary,
    reader: line.reader,
    writeMBps: line.writeMBps,
    readMBps: line.readMBps,
    error: line.error,
    clockBack: line.clockBack,
    count: line.count ?? null,
    errors: line.errors ?? null,
    seconds: line.seconds ?? null
  }
}

/**
 * The one name of a card: its My cards name. Found only when exactly one My cards record has this card's fingerprint AND
 * this history has exactly one card. Otherwise nothing is guessed, and the history keeps its own label.
 */
async function rememberedName(key: string, singleCard: boolean): Promise<{ id: string; name: string } | null> {
  if (!singleCard) return null
  const same = (await loadCards(MY_CARDS_DIR())).cards.filter((c) => c.snapshot.fingerprint === key)
  return same.length === 1 ? { id: same[0]!.id, name: same[0]!.name } : null
}

function cardView(file: CardFile) {
  const ordered = [...file.lines].sort((a, b) => a.seq - b.seq)
  return {
    slot: file.slot,
    label: file.label,
    names: file.names,
    middleWriteMBps: middleWrite(file),
    warnings: warningsFor(file),
    changeNote: speedChangeSentence(
      ordered
        .filter((l) => l.kind === 'speed' && l.writeMBps !== null)
        .map((l) => ({ date: l.date, writeMBps: l.writeMBps as number, reader: l.reader, error: l.error }))
    ),
    rows: ordered.map(rowOf)
  }
}

function questionView(group: Held) {
  return {
    name: group.name,
    reason: group.reason,
    suggestedSlot: group.suggested,
    candidates: group.candidates.map((c) => ({ slot: c.slot, label: c.label, names: c.names })),
    count: group.lines.length,
    // Errors show at once, even while the question waits.
    errors: group.lines.filter((l) => l.error).map((l) => ({ date: l.date, summary: l.summary })),
    summaries: group.lines.slice(-3).map((l) => ({ date: l.date, summary: l.summary }))
  }
}

const SLOT_MAX = 1000

function slotOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= SLOT_MAX ? value : null
}

function cleanLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null
  // No control characters; a label is a few words.
  if (/[\u0000-\u001f\u007f]/.test(value)) return null
  const trimmed = value.trim()
  return trimmed.length <= 60 ? trimmed : null
}

async function statusOf(context: ToolContext) {
  const key = keyFor(context.drive)
  if (key === null) {
    return {
      state: 'unknown' as const,
      message: "This computer didn't report all the card's sizes, so its history can't be told apart from other cards. Nothing is kept for it.",
      cards: [],
      question: null,
      setAside: []
    }
  }
  const loaded = await loadCard(healthStore(), key, localDate())
  const remembered = await rememberedName(key, loaded.files.length === 1)
  const candidates = await carryCandidates(healthStore(), context.drive).catch(() => [])
  const carry = candidates[0] ? { oldKey: candidates[0].oldKey, date: candidates[0].date } : null
  const groups = loaded.pending?.groups ?? []
  const heldErrors = groups.flatMap((g) => g.lines.map(warningForLine).filter((w) => w !== null))
  const setAsideNote =
    loaded.setAside.length > 0 ? `A history file couldn't be read. It was set aside as ${loaded.setAside.join(', ')} and a new history was started. The card was not touched.` : null
  if (loaded.status === 'unreadable') {
    return { state: 'unreadable' as const, message: loaded.problem, cards: loaded.files.map(cardView), question: null, questions: [], heldWarnings: heldErrors, setAside: loaded.setAside }
  }
  // A damaged file set aside leaves no readable result: say it couldn't be read, never "No results are kept".
  if (loaded.setAside.length > 0 && loaded.status === 'none' && setAsideNote !== null) {
    return { state: 'unreadable' as const, message: setAsideNote, cards: [], question: null, questions: [], heldWarnings: heldErrors, setAside: loaded.setAside }
  }
  return {
    state: loaded.status === 'none' ? ('none' as const) : ('ok' as const),
    message: setAsideNote,
    cards: loaded.files.map((f) => (remembered ? { ...cardView(f), label: remembered.name } : cardView(f))),
    question: groups[0] ? questionView(groups[0]) : null,
    questions: groups.map(questionView),
    heldWarnings: heldErrors,
    setAside: loaded.setAside,
    carry
  }
}

export const tool: MainTool = {
  id: 'card-health',
  actions: {
    /** Every card's history for this card's fingerprint, plus any question waiting for an answer. */
    async status(context) {
      return statusOf(context)
    },

    /** Answers "Is this the card you called ...?": a card number from the list, or a new card. */
    async answer(context, args) {
      const raw = (args as { choice?: unknown } | null)?.choice
      const slot = slotOf(raw)
      const choice = raw === 'new' ? ('new' as const) : slot === null ? null : { slot }
      if (choice === null) return { status: 'failed' as const, message: 'Choose a card, or choose that it is a new card.' }
      const key = keyFor(context.drive)
      if (key === null) return { status: 'unknown' as const, message: "This computer didn't report the card's sizes." }
      const outcome = await answerPending(healthStore(), context.drive, choice, localDate())
      return { ...outcome, view: await statusOf(context) }
    },

    /** "Yes, the same card with a new life": the history goes on under this card's new fingerprint. */
    async carryYes(context, args) {
      const oldKey = (args as { oldKey?: unknown } | null)?.oldKey
      const candidates = await carryCandidates(healthStore(), context.drive).catch(() => [])
      if (typeof oldKey !== 'string' || !candidates.some((c) => c.oldKey === oldKey)) return { status: 'failed' as const, message: 'That question is no longer waiting.', view: await statusOf(context) }
      const outcome = await carryHistory(healthStore(), context.drive, oldKey, localDate())
      return { ...outcome, view: await statusOf(context) }
    },

    /** "No, it is a different card": the old history stays where it was, and the question is not asked again. */
    async carryNo(context, args) {
      const oldKey = (args as { oldKey?: unknown } | null)?.oldKey
      const candidates = await carryCandidates(healthStore(), context.drive).catch(() => [])
      if (typeof oldKey === 'string' && candidates.some((c) => c.oldKey === oldKey)) await dropCarry(healthStore(), oldKey).catch(() => undefined)
      return { status: 'done' as const, message: 'The new card starts its own history.', view: await statusOf(context) }
    },

    /** "This is a different card": moves the card's latest result to a new card with the same name. */
    async split(context, args) {
      const slot = slotOf((args as { slot?: unknown } | null)?.slot)
      if (slot === null || (args as { confirm?: unknown } | null)?.confirm !== true) return { status: 'failed' as const, message: 'Nothing was moved.' }
      const outcome = await splitLatest(healthStore(), context.drive, slot, localDate())
      return { ...outcome, view: await statusOf(context) }
    },

    /** Gives a card a name the person chooses. Words only; no paths. */
    async rename(context, args) {
      const slot = slotOf((args as { slot?: unknown } | null)?.slot)
      const label = cleanLabel((args as { label?: unknown } | null)?.label)
      const key = keyFor(context.drive)
      if (slot === null || label === null || key === null) {
        return { status: 'failed' as const, message: 'That name is too long or has characters that are not allowed.' }
      }
      // One name per card: when this card is the only one in its history, the name is its My cards name. A card not
      // remembered yet is remembered now, with this name.
      const only = (await loadCard(healthStore(), key, localDate())).files.length === 1 && slot === 1
      if (only) {
        // Loaded here, not at the top: my-cards.ts registers its IPC handlers when it loads.
        const { remember: rememberHere, rename: renameRecord } = await import('./my-cards')
        const found = await rememberedName(key, true)
        const result = found ? await renameRecord({ recordId: found.id, name: label }) : await rememberHere(context, { name: label })
        const r = result as { ok?: boolean; value?: { status?: string } }
        const status = r.value?.status
        if (r.ok === true && status === 'ask') return { status: 'failed' as const, message: 'This card could be one you remembered. Answer that question on My cards first.', view: await statusOf(context) }
        const ok = r.ok === true
        return { status: ok ? ('done' as const) : ('failed' as const), message: ok ? 'Name saved.' : 'That name could not be saved.', view: await statusOf(context) }
      }
      const result = await renameCard(healthStore(), key, slot, label, localDate())
      return { status: result === 'done' ? ('done' as const) : ('failed' as const), message: result === 'done' ? 'Name saved.' : 'That card is not in this history.', view: await statusOf(context) }
    },

    /** Deletes one card's history file. The window asks first; the confirm flag must be sent. */
    async remove(context, args) {
      const slot = slotOf((args as { slot?: unknown } | null)?.slot)
      const confirmed = (args as { confirm?: unknown } | null)?.confirm === true
      const key = keyFor(context.drive)
      if (slot === null || !confirmed || key === null) return { status: 'failed' as const, message: 'Nothing was deleted.' }
      const removed = await deleteCard(healthStore(), key, slot)
      return { status: removed ? ('done' as const) : ('failed' as const), message: removed ? 'This card’s history was deleted. Nothing else was touched.' : 'That card is not in this history.', view: await statusOf(context) }
    }
  }
}

