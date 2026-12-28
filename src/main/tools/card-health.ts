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
  keyFor,
  loadCard,
  nodeHealthStore,
  renameCard,
  middleWrite,
  splitLatest,
  warningsFor,
  type CardFile,
  type HealthLine,
  type HealthStore,
  type NewLine,
  type Held
} from '../../core/card-health'
import type { CheckResult } from '../../core/card-errors'
import type { SpeedOutcome } from '../../core/card-speed'
import type { Judgement } from '../../core/card-capacity'
import { capacityOutcome } from '../../core/card-health'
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

/** A speed test that finished. A stopped test has no result, so nothing is kept. */
export async function recordSpeedOutcome(drive: Drive, outcome: SpeedOutcome): Promise<void> {
  try {
    if (outcome.status === 'stopped') return
    const line: NewLine =
      outcome.status === 'done'
        ? {
            date: localDate(),
            kind: 'speed',
            error: false,
            summary:
              outcome.readMBps === null
                ? `Speed test: writing ${outcome.writeMBps.toFixed(1)} MB per second. Read speed not measured.`
                : `Speed test: writing ${outcome.writeMBps.toFixed(1)} MB per second, reading ${outcome.readMBps.toFixed(1)} MB per second.`,
            reader: readerOf(drive),
            writeMBps: outcome.writeMBps,
            readMBps: outcome.readMBps
          }
        : {
            date: localDate(),
            kind: 'speed',
            error: true,
            summary: 'Speed test: the data read back did not match what was written.',
            reader: readerOf(drive),
            writeMBps: null,
            readMBps: null
          }
    await addResult(healthStore(), drive, line)
  } catch {
    // The test has finished; a failure to keep its result must not change what the person sees from the test.
  }
}

/** The card-errors check. "Could not check" is not a result, so nothing is kept for it. */
export async function recordCheckResult(drive: Drive, result: CheckResult, filesystem: string): Promise<void> {
  try {
    if (result.answer === 'could-not-check') return
    const found = result.answer === 'errors-found'
    await addResult(healthStore(), drive, {
      date: localDate(),
      kind: 'check',
      error: found,
      summary: found
        ? `File system check on ${filesystem}: errors found.`
        : `File system check on ${filesystem}: no errors found.`,
      reader: readerOf(drive),
      writeMBps: null,
      readMBps: null
    })
  } catch {
    // See recordSpeedOutcome.
  }
}

/** The capacity test's verify step. Anything other than a clean pass is an error the person should see. */
/** Called only for a finished verify. Stopped, not-finished and couldn't-check runs never reach here, so they keep no result. */
export async function recordCapacityJudgement(drive: Drive, judgement: Judgement): Promise<void> {
  try {
    const word = capacityOutcome(judgement.kind)
    await addResult(healthStore(), drive, {
      date: localDate(),
      kind: 'capacity',
      error: word.error,
      summary: word.summary,
      reader: readerOf(drive),
      writeMBps: null,
      readMBps: null
    })
  } catch {
    // See recordSpeedOutcome.
  }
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
    errors: line.errors ?? null
  }
}

function cardView(file: CardFile) {
  const ordered = [...file.lines].sort((a, b) => a.seq - b.seq)
  return {
    slot: file.slot,
    label: file.label,
    names: file.names,
    middleWriteMBps: middleWrite(file),
    warnings: warningsFor(file),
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
  const groups = loaded.pending?.groups ?? []
  const heldErrors = groups.flatMap((g) => g.lines.filter((l) => l.error).map((l) => ({ kind: 'error' as const, text: `A read or verify error was recorded on ${l.date}: ${l.summary} Copy your saves off this card now, while it still reads.` })))
  const setAsideNote =
    loaded.setAside.length > 0 ? `A history file could not be read. It was set aside as ${loaded.setAside.join(', ')} and a new history was started. The card was not touched.` : null
  if (loaded.status === 'unreadable') {
    return { state: 'unreadable' as const, message: loaded.problem, cards: loaded.files.map(cardView), question: null, questions: [], heldWarnings: heldErrors, setAside: loaded.setAside }
  }
  return {
    state: loaded.status === 'none' ? ('none' as const) : ('ok' as const),
    message: setAsideNote,
    cards: loaded.files.map(cardView),
    question: groups[0] ? questionView(groups[0]) : null,
    questions: groups.map(questionView),
    heldWarnings: heldErrors,
    setAside: loaded.setAside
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

