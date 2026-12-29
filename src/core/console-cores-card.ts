import { checkDrive } from './safety'
import type { Drive } from './types'
import { CHOICE_FILE, MAX_CHOICE_BYTES, MAX_REPORT_BYTES, REPORT_FILE, checkConsoleChoice, formatChoiceFile, parseConsoleReport, type ConsoleReport } from './console-report'
import { Changed, FOLDER, cardFor, readFileSafely, writeCard, writeFileSafely } from './handheld'

/*
 * Card reads and the one save for the emulator and core per console. Reads only report what is on the card. The save
 * checks the choice against the report the handheld wrote, and keeps the version it read: if the card changed since,
 * nothing is written. Writes go through the same safe writer as the other handheld settings.
 */

export type ConsoleCoresRead =
  | { status: 'ok'; report: ConsoleReport; choice: { lines: { system: string; emulator: string; core: string }[]; version: string } | null; version: string | null }
  | { status: 'start-first' }
  | { status: 'failed'; reason: 'not-supported' | 'damaged'; detail?: string }

export async function readConsoleCores(drive: Drive): Promise<ConsoleCoresRead> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'not-supported' }
  try {
    const card = await cardFor(drive)
    if (!card.ok) return { status: 'failed', reason: 'not-supported' }
    const report = await readFileSafely(`${card.root}/${FOLDER}/${REPORT_FILE}`, MAX_REPORT_BYTES)
    if (report.kind === 'missing') return { status: 'start-first' }
    if (report.kind !== 'file') return { status: 'failed', reason: 'damaged', detail: 'The report is too big to be read.' }
    const parsed = parseConsoleReport(report.text)
    if (parsed.status === 'damaged') return { status: 'failed', reason: 'damaged', detail: parsed.reason }
    const choiceFile = await readFileSafely(`${card.root}/${FOLDER}/${CHOICE_FILE}`, MAX_CHOICE_BYTES)
    let choice: { lines: { system: string; emulator: string; core: string }[]; version: string } | null = null
    let version: string | null = null
    if (choiceFile.kind === 'file') {
      choice = { lines: parseChoiceLines(choiceFile.text), version: choiceFile.version }
      version = choiceFile.version
    }
    return { status: 'ok', report: parsed, choice, version }
  } catch {
    return { status: 'failed', reason: 'not-supported' }
  }
}

function parseChoiceLines(text: string): { system: string; emulator: string; core: string }[] {
  return text
    .split(/\r?\n/)
    .filter((line) => line !== '')
    .map((line) => {
      const [system = '', emulator = '', core = ''] = line.split('\t')
      return { system, emulator, core }
    })
}

export type ConsoleCoresSave =
  | { status: 'done' }
  | { status: 'failed'; reason: 'invalid' | 'start-first' | 'not-listed' | 'changed' | 'card-full' | 'card-removed' | 'other' | 'not-supported' | 'damaged'; detail?: string }
  | { status: 'changed' }

/**
 * Saves the choice (one pair per console) to console-cores.txt. Every choice is checked against the report first; a
 * choice the report does not offer is refused with its reason and nothing is written. `version` is the one from the
 * last read (null when there was no choice file).
 */
export async function saveConsoleCores(
  drive: Drive,
  choices: { system: string; emulator: string; core: string }[],
  version: string | null
): Promise<ConsoleCoresSave> {
  const read = await readConsoleCores(drive)
  if (read.status === 'start-first') return { status: 'failed', reason: 'start-first' }
  if (read.status === 'failed') return { status: 'failed', reason: read.reason, detail: read.detail }
  if (read.report.status !== 'ok') return { status: 'failed', reason: 'damaged', detail: 'The system list could not be read on the handheld.' }
  const text = formatChoiceFile(choices)
  if (text === null) return { status: 'failed', reason: 'invalid' }
  for (const c of choices) {
    const ok = checkConsoleChoice(read.report, c)
    if (!ok.ok) return { status: 'failed', reason: 'not-listed', detail: ok.reason }
  }
  if (version !== (read.version ?? null)) return { status: 'changed' }
  const outcome = await writeCard(drive, async (root) => {
    const current = await readFileSafely(`${root}/${FOLDER}/${CHOICE_FILE}`, MAX_CHOICE_BYTES)
    const now = current.kind === 'file' ? current.version : null
    if (now !== version) throw new Changed()
    await writeFileSafely(`${root}/${FOLDER}`, CHOICE_FILE, Buffer.from(text, 'utf8'))
  })
  if (outcome.status === 'done') return { status: 'done' }
  if (outcome.status === 'changed') return { status: 'changed' }
  return { status: 'failed', reason: outcome.reason === 'card-full' || outcome.reason === 'card-removed' ? outcome.reason : 'other' }
}

