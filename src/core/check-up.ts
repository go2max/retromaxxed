/**
 * The New Device Check-Up (issue #143): one read-only pass over a card, ending in a short report.
 * It only reads. It reuses the checks the app already has (identify, scan, listing, backup) and never writes to the card.
 *
 * Every step ends in one of six words: Fine, Look at this, Unknown, Run separately, Not run yet, Not available yet.
 * A step that can't be read is Unknown, never Fine. One unreadable part doesn't stop the others.
 */
import { access, statfs } from 'node:fs/promises'
import { checkBackup, listBackups } from './backup'
import { findCloneHint, identifyChip, identifyScreen, RK3326_NAME } from './identify'
import { listGamesIn, type PartitionListing } from './listing'
import { findBootPartition, gamesPartitions, scanBoot, withGamesPartition } from './scan'
import { identifyKnownSystem, type SystemName } from './system-name'
import { cleanLines } from './help-bundle'
import { BLOCK_DETAIL, BLOCK_SENTENCE, type PartitionCheck } from './write-gate'
import type { ChipResult, Drive, DtbFile, Partition } from './types'
import {
  GENUINE_NOTE,
  HANDHELD_CHECKS,
  VERDICT_WORD,
  type BackupCheckWord,
  type BackupMade,
  type CheckStep,
  type CheckUpResult,
  type MadeThisCheck,
  type SpeedMade,
  type StepId,
  type Verdict
} from './check-up-types'

export * from './check-up-types'

/** Free space below this is "Look at this" on the games partition. */
export const LOW_SPACE_BYTES = 512 * 1024 * 1024

const START_LABELS = new Set(['BOOT', 'EMUELEC'])
const GAMES_LABELS = new Set(['EASYROMS', 'EEROMS'])
const MB = 1024 * 1024

/** The card was taken out while it was being read. The window shows this as an error, not as a report. */
export class CardRemovedError extends Error {
  constructor() {
    super('The card was taken out.')
    this.name = 'CardRemovedError'
  }
}

export interface CheckUpDeps {
  /** Reads the start-up partition's hardware files. Tests replace it to inject a failure. */
  readBoot?: (folder: string) => Promise<{ dtbs: DtbFile[]; hasBootIni: boolean; files: string[] | null; missingInUse?: string[] }>
  /** Lists games in one games partition. Tests replace it to inject a failure. */
  listGames?: (folder: string) => Promise<PartitionListing>
  /** The date to print in the report. Tests replace it. */
  now?: () => Date
}

export interface CheckUpRun {
  drive: Drive
  vault: string
  signal: AbortSignal
  progress(done: number, total: number): void
  /** The backup and quick test already made in this check, if any. The main process keeps them. */
  made?: MadeThisCheck
  /** The exFAT file-list checks of this card, read just now by the main process. Undefined when they were not run. */
  cardFiles?: PartitionCheck[]
}

/** Keeps only characters that are safe to show. Card text is untrusted. */
function safe(text: string, max = 60): string {
  return text.replace(/[^A-Za-z0-9 ._()+-]/g, '?').slice(0, max)
}

function labelOf(p: Partition): string {
  return (p.label ?? '').toUpperCase()
}

function day(iso: string): string {
  return new Date(iso).toISOString().slice(0, 10)
}

function gigabytes(bytes: number): string {
  return `${(bytes / 1e9).toFixed(1)} GB`
}

/** True when the folder can still be seen. Used to tell a card that was pulled out from a file that can't be read. */
async function stillThere(folder: string): Promise<boolean> {
  return access(folder).then(
    () => true,
    () => false
  )
}

/**
 * Runs one read. If it fails and the card is still there, the part is "couldn't be read" (null).
 * If the card has gone, the whole check fails instead of giving a report.
 */
async function attempt<T>(folder: string, task: () => Promise<T>): Promise<T | null> {
  try {
    return await task()
  } catch {
    if (await stillThere(folder)) return null
    throw new CardRemovedError()
  }
}

function step(id: StepId, title: string, verdict: Verdict, sentence: string, action: string | null = null, details: string[] = []): CheckStep {
  return { id, title, verdict, sentence, action, details }
}

/** The first step: the card's file list (see exfat-check.ts). Names of files and folders are cut out of the lines. */
export function cardFilesStep(checks: PartitionCheck[] | undefined): CheckStep {
  const title = 'Card file list'
  if (!checks) return step('card-files', title, 'unknown', "The card's file list was not checked.")
  if (checks.length === 0) return step('card-files', title, 'fine', 'This card has no exFAT partition, so there is no file list to check.')
  // The handheld reason is added once, below, so the check's own copy of it is left out here.
  const details = checks
    .flatMap((c) => c.lines)
    .filter((line) => !line.startsWith('Your handheld may refuse to save on this card.'))
    .map((line) => safe(line.replace(/ Affected: .*$/, ''), 200))
  if (checks.some((c) => c.verdict === 'dont-write')) {
    return step('card-files', title, 'look', BLOCK_SENTENCE, 'Make a full backup on the Backup tab before you change anything on this card.', [
      BLOCK_DETAIL,
      ...details
    ])
  }
  if (checks.some((c) => c.verdict === 'could-not-check')) {
    return step('card-files', title, 'unknown', "Couldn't check this card's file list.", null, details)
  }
  return step('card-files', title, 'fine', 'No problems found in how this card keeps its files.', null, details)
}

/** Runs the whole check. Only reads. Throws CardRemovedError if the card is taken out, and stops on cancel. */
export async function runCheckUp(run: CheckUpRun, deps: CheckUpDeps = {}): Promise<CheckUpResult> {
  const readBoot = deps.readBoot ?? scanBoot
  const listGames = deps.listGames ?? ((folder: string) => listGamesIn(folder, { titles: false }))
  const drive = await withGamesPartition(run.drive)
  const total = 11
  let done = 0
  const tick = () => run.progress(++done, total)
  const stop = () => run.signal.throwIfAborted()

  // Hardware files: read once, used by chip, board, screen and the system name.
  stop()
  const boot = drive.partitions.find((p) => START_LABELS.has(labelOf(p))) ?? (await findBootPartition(drive))
  let hardware: { dtbs: DtbFile[]; hasBootIni: boolean; files: string[] | null; missingInUse?: string[] } | null = null
  let bootState: 'absent' | 'unreadable' | 'ok' = 'absent'
  if (boot) {
    if (!boot.mountPath) bootState = 'unreadable'
    else {
      hardware = await attempt(boot.mountPath, () => readBoot(boot.mountPath!))
      bootState = hardware ? 'ok' : 'unreadable'
    }
  }
  const dtbs = hardware?.dtbs ?? []
  // Null when the start-up files could not be listed, so the system name is "Couldn't tell", not "Unknown".
  const startUpFiles = hardware?.files ?? null
  tick()

  // Games listing: read once, used by games and saves.
  stop()
  const gamesParts = drive.partitions.filter((p) => GAMES_LABELS.has(labelOf(p)))
  const mountedGames = gamesPartitions(drive)
  let listing: PartitionListing | null = null
  let gamesState: 'absent' | 'unreadable' | 'ok' = 'absent'
  if (gamesParts.length > 0) {
    if (mountedGames.length < gamesParts.length) gamesState = 'unreadable'
    else {
      const folders = mountedGames.map((p) => p.mountPath!)
      const parts: PartitionListing[] = []
      for (const folder of folders) {
        const one = await attempt(folder, () => listGames(folder))
        if (!one) break
        parts.push(one)
      }
      if (parts.length === folders.length) {
        listing = {
          games: parts.flatMap((p) => p.games),
          notes: parts.flatMap((p) => p.notes),
          unreadableFiles: parts.reduce((n, p) => n + p.unreadableFiles, 0)
        }
        gamesState = 'ok'
      } else gamesState = 'unreadable'
    }
  }
  tick()

  const steps: CheckStep[] = []
  const warnings: string[] = []

  stop()
  steps.push(cardFilesStep(run.cardFiles))
  const backup = await backupStep(run.vault, run.made?.backup)
  steps.push(backup.step)
  warnings.push(...backup.warnings)
  tick()

  // Chip.
  stop()
  const chip: ChipResult = bootState === 'ok' ? identifyChip(dtbs) : { chip: 'unknown', found: null, evidence: [] }
  steps.push(chipStep(chip, bootState))
  tick()

  // Board.
  stop()
  steps.push(boardStep(dtbs, bootState))
  tick()

  // Screen files.
  stop()
  steps.push(screenStep(dtbs, bootState, hardware?.missingInUse ?? []))
  tick()

  // System and version.
  stop()
  const systemName = identifyKnownSystem({
    labels: drive.partitions.map((p) => p.label),
    startUpFiles,
    hasStartUpPartition: boot !== undefined
  })
  steps.push(systemStep(systemName))
  steps.push(step('version', 'System version', 'later', 'Reading the exact system version is not available yet.'))
  tick()

  // Partitions.
  stop()
  steps.push(partitionsStep(drive.partitions, boot, bootState, gamesParts, mountedGames.length))
  tick()

  // Games and saves.
  stop()
  steps.push(gamesStep(listing, gamesState))
  steps.push(savesStep(listing, gamesState))
  tick()

  // Free space.
  stop()
  steps.push(await freeSpaceStep(boot, bootState, mountedGames[0] ?? null))
  tick()

  steps.push(speedStep(run.made?.speed))
  steps.push(
    step(
      'erase-test',
      'Card size test',
      'separate',
      'This check does not run it, because it fills the card and erases what is on it. Use "Is this card\'s size real?" on the Tools tab, and only on a spare or new empty card.'
    )
  )
  steps.push(step('image', 'Full image', 'later', 'Making a full image is not available yet. The Backup tab covers the files it can save.'))
  tick()

  // The chip warning comes first, so a card for another chip is the first thing read.
  if (chip.chip === 'other') {
    warnings.unshift(
      `This card is made for ${chip.found ?? 'a different chip'}, not an RK3326 or PX30 handheld. Do not write a system to this card.`
    )
  }
  return { warnings, steps }
}

const BACKUP_TITLE = 'Backup on this computer'
const MAKE_HINT = 'Make a backup now, below, before you change anything on the card.'

/** Words for a backup that was checked and did not pass. Used at the top of the report and in the step. */
function badCheckWords(check: BackupCheckWord): string {
  if (check === 'damaged') return 'is damaged'
  if (check === 'no-record') return 'has no list inside it, so its files could not be checked'
  if (check === 'missing') return 'could not be found again'
  return 'was stopped before it was checked'
}

/**
 * The backup step. A backup made in this check is judged only by the #19 check: Fine only when that says good.
 * Otherwise the newest backup already on this computer is judged the same way.
 */
async function backupStep(vault: string, made: BackupMade | undefined): Promise<{ step: CheckStep; warnings: string[] }> {
  if (made) return { step: madeBackupStep(made), warnings: madeBackupWarnings(made) }
  const list = await listBackups(vault).catch(() => null)
  if (list === null) return { step: step('backup', BACKUP_TITLE, 'unknown', 'The backups on this computer could not be read.'), warnings: [] }
  if (list.length === 0) {
    return { step: step('backup', BACKUP_TITLE, 'look', 'There is no backup on this computer yet.', MAKE_HINT), warnings: [] }
  }
  const newest = list.find((b) => b.complete)
  if (!newest) {
    return { step: step('backup', BACKUP_TITLE, 'look', 'The only backups here are incomplete.', MAKE_HINT), warnings: [] }
  }
  const check = await checkBackup(vault, newest.name).catch(() => null)
  if (check === null) return { step: step('backup', BACKUP_TITLE, 'unknown', 'The newest backup could not be checked.'), warnings: [] }
  if (check.status === 'good') {
    // The backups on this computer are one list for every card, so a good one isn't proof that this card has one.
    return {
      step: step(
        'backup',
        BACKUP_TITLE,
        'look',
        `A complete backup from ${day(newest.created)} is here, and its files match its list. The app can't tell which card it came from.`,
        "If it isn't from this card, make one now, below.",
        [`${check.files} files`]
      ),
      warnings: []
    }
  }
  if (check.status === 'stopped') {
    return { step: step('backup', BACKUP_TITLE, 'unknown', 'Checking the newest backup was stopped.'), warnings: [] }
  }
  const words = badCheckWords(check.status)
  const message = `The newest backup on this computer ${words}.`
  return {
    step: step('backup', BACKUP_TITLE, 'look', message, MAKE_HINT),
    warnings: [message]
  }
}

/** The step for a backup made in this check. Its check decides the verdict. */
function madeBackupStep(made: BackupMade): CheckStep {
  if (made.kind === 'nothing') {
    return step('backup', BACKUP_TITLE, 'look', 'There was nothing on the card to back up.', 'Check the card on the Overview tab.')
  }
  if (made.kind === 'failed') {
    return step('backup', BACKUP_TITLE, 'look', `The backup could not be made. ${FAILED_WORDS[made.reason]}.`, 'Fix the problem and make the backup again.')
  }
  if (made.kind === 'incomplete') {
    return step('backup', BACKUP_TITLE, 'look', 'The backup is missing some files, so it is not complete.', 'Make the backup again.', [`${made.files} files saved`])
  }
  if (made.check === 'good') {
    return step('backup', BACKUP_TITLE, 'fine', 'The backup made in this check is complete, and its files match its list.', null, [`${made.files} files`])
  }
  if (made.check === 'stopped') {
    return step('backup', BACKUP_TITLE, 'unknown', 'Checking the backup made in this check was stopped.')
  }
  return step('backup', BACKUP_TITLE, 'look', `The backup made in this check ${badCheckWords(made.check)}.`, 'Make the backup again before you change anything on the card.')
}

/** Problems with a backup made in this check, for the top of the report. */
function madeBackupWarnings(made: BackupMade): string[] {
  if (made.kind === 'failed') return [`The backup made in this check failed. ${FAILED_WORDS[made.reason]}.`]
  if (made.kind === 'incomplete') return ['The backup made in this check is missing some files.']
  if (made.kind === 'checked' && made.check !== 'good' && made.check !== 'stopped') {
    return [`The backup made in this check ${badCheckWords(made.check)}.`]
  }
  return []
}

const FAILED_WORDS: Record<'disk-full' | 'unsafe-folder' | 'card-removed' | 'only-damaged-settings' | 'place-missing' | 'place-unusable' | 'other', string> = {
  'place-missing': 'The backup folder is not there',
  'place-unusable': "The backup folder can't be used",
  'disk-full': 'The computer is out of space',
  'unsafe-folder': 'The backup folder is on the card',
  'card-removed': 'The card was taken out',
  'only-damaged-settings': 'The only settings backup on the card is damaged',
  other: 'Something went wrong'
}

function systemStep(name: SystemName): CheckStep {
  const title = 'System'
  if (name.status === 'certain' || name.status === 'most-likely') {
    const sentence =
      name.status === 'certain'
        ? `The card matches ${name.system}.`
        : `Most likely ${name.system}, ${name.fromNote ? 'from the handheld\'s note' : 'from the markers on the card'}.`
    return step('system', title, 'fine', sentence, null, name.evidence)
  }
  if (name.status === 'handheld-said') {
    return step('system', title, 'fine', `The handheld said ${name.system} at its last start.`, null, name.evidence)
  }
  if (name.status === 'cant-tell') {
    return step('system', title, 'unknown', "Can't tell which system this card is for.", null, name.evidence)
  }
  if (name.status === 'couldnt-tell') {
    return step('system', title, 'unknown', "The start-up files could not be read, so the system's name is not known.", null, name.evidence)
  }
  return step('system', title, 'unknown', 'No marker for a named system was found on this card.', null, name.evidence)
}

const STOP_WORDS: Record<string, string> = {
  cancelled: 'you stopped it',
  'card-gone': 'the card was taken out',
  full: 'the card is full',
  'read-only': 'the card is read-only',
  error: 'something went wrong'
}

/** The quick card test. It runs only from this check, after the person has agreed. Before that it is "Not run yet". */
function speedStep(made: SpeedMade | undefined): CheckStep {
  const title = 'Quick card test'
  if (!made) {
    return step(
      'speed-test',
      title,
      'not-run',
      'This check does not write to the card yet. The quick test writes one temporary file, reads it back and removes it. It runs only if you agree.'
    )
  }
  if (made.kind === 'done') {
    const read = made.readMBps === null ? 'Read speed not measured.' : `Read speed ${made.readMBps.toFixed(1)} MB/s.`
    if (made.leftover > 0) {
      return step(
        'speed-test',
        title,
        'look',
        `The quick test ran, but ${made.leftover} of its temporary files are still on the card.`,
        'Remove them with "How fast is this card?" on the Tools tab.',
        [`Wrote and read back ${made.testMegabytes} MB`]
      )
    }
    return step('speed-test', title, 'fine', `Wrote and read back ${made.testMegabytes} MB. The temporary file was removed.`, null, [
      `Write speed ${made.writeMBps.toFixed(1)} MB/s`,
      read
    ])
  }
  if (made.kind === 'mismatch') {
    return step(
      'speed-test',
      title,
      'look',
      'The data read back did not match what was written. The card may be faulty.',
      'Do not trust this card with saves until it has been checked again.',
      made.leftover > 0 ? [`${made.leftover} temporary file(s) still on the card`] : []
    )
  }
  const why = STOP_WORDS[made.reason] ?? 'it did not finish'
  if (made.leftover > 0) {
    return step(
      'speed-test',
      title,
      'look',
      `The quick test stopped (${why}), and ${made.leftover} of its temporary files are still on the card.`,
      'Remove them with "How fast is this card?" on the Tools tab.'
    )
  }
  return step('speed-test', title, 'unknown', `The quick test stopped (${why}). Its temporary files were removed where possible.`)
}

function chipStep(chip: ChipResult, bootState: 'absent' | 'unreadable' | 'ok'): CheckStep {
  const title = 'Chip'
  if (bootState === 'absent') return step('chip', title, 'unknown', 'No hardware files were found on the card, so the chip is not known.')
  if (bootState === 'unreadable') return step('chip', title, 'unknown', 'The start-up partition could not be read, so the chip is not known.')
  if (chip.chip === 'rk3326') return step('chip', title, 'fine', `The hardware files are for ${RK3326_NAME}.`)
  if (chip.chip === 'other') {
    return step(
      'chip',
      title,
      'look',
      `The hardware files are for ${chip.found ?? 'a different chip'}, not ${RK3326_NAME}.`,
      'Do not write a system to this card. The Hardware tab shows what it holds.'
    )
  }
  return step('chip', title, 'unknown', chip.evidence[0] ?? 'The hardware files do not show a chip we can name.')
}

function boardStep(dtbs: DtbFile[], bootState: 'absent' | 'unreadable' | 'ok'): CheckStep {
  const title = 'Board'
  if (bootState !== 'ok') return step('board', title, 'unknown', 'The hardware files could not be read, so the board is not known.')
  const clone = findCloneHint(dtbs)
  if (clone) {
    return step(
      'board',
      title,
      'look',
      'One of the hardware files is one often seen on clone handhelds.',
      'Compare the Hardware tab with what the seller listed before you rely on this card.'
    )
  }
  const active = dtbs.filter((d) => d.active)
  const model = (active.length > 0 ? active : dtbs).find((d) => d.model)?.model
  if (!model) return step('board', title, 'unknown', 'The hardware files do not name a board.')
  return step('board', title, 'fine', `The hardware files name the board as "${safe(model)}".`)
}

function screenStep(dtbs: DtbFile[], bootState: 'absent' | 'unreadable' | 'ok', missingInUse: string[] = []): CheckStep {
  const title = 'Screen files'
  if (bootState !== 'ok') return step('screen', title, 'unknown', 'The hardware files could not be read, so the screen is not known.')
  if (missingInUse.length > 0) {
    return step('screen', title, 'look', `The start-up file in use asks for ${safe(missingInUse.join(', '), 80)}, which is not on the card.`, 'Check boot.ini on the start-up partition. The Black screen helper can show what to do.')
  }
  const screen = identifyScreen(dtbs)
  if (screen.status === 'conflict') {
    return step(
      'screen',
      title,
      'look',
      'The start-up files in use ask for different screens.',
      'Check the Hardware tab. The files in use should agree.'
    )
  }
  if (screen.status === 'unknown') return step('screen', title, 'unknown', 'The screen does not match any screen we know yet.')
  const models = screen.models.map((m) => safe(m, 40)).join(', ')
  if (screen.mayBeClone) {
    return step(
      'screen',
      title,
      'look',
      'This screen is used by clone handhelds.',
      'Check the Hardware tab before you rely on this card.',
      models ? [`Used in: ${models}`] : []
    )
  }
  return step(
    'screen',
    title,
    'fine',
    screen.panel ? `The screen matches ${safe(screen.panel, 30)}.` : 'The screen matches a known screen.',
    null,
    models ? [`Used in: ${models}`] : []
  )
}

function partitionsStep(
  partitions: Partition[],
  boot: Partition | undefined,
  bootState: 'absent' | 'unreadable' | 'ok',
  gamesParts: Partition[],
  mountedGames: number
): CheckStep {
  const title = 'Partitions'
  const details = partitions.map(
    (p) => `${p.label ? safe(p.label, 20) : 'No name'}: ${p.filesystem ? safe(p.filesystem, 20) : 'format unknown'}, ${p.mountPath ? 'readable' : 'not readable here'}`
  )
  if (partitions.length === 0) {
    return step(
      'partitions',
      title,
      'look',
      'The card lists no partitions, so it may be damaged.',
      'Do not format or repair it. The Overview tab shows what this computer can see.',
      details
    )
  }
  const hasStart = bootState !== 'absent'
  const hasGames = gamesParts.length > 0
  if (!hasStart && !hasGames) {
    return step(
      'partitions',
      title,
      'look',
      'Neither a start-up (BOOT) partition nor a games (EASYROMS) partition was found.',
      'Do not format or repair this card. The Overview tab lists its partitions.',
      details
    )
  }
  if (!hasStart) {
    return step('partitions', title, 'unknown', 'No start-up (BOOT) partition was found. This may be a card for games only.', null, details)
  }
  if (!hasGames) {
    return step(
      'partitions',
      title,
      'look',
      'No games (EASYROMS) partition was found.',
      'Check the partitions on the Overview tab. On a two-card handheld, games may be on the other card.',
      details
    )
  }
  if (boot && !boot.mountPath) {
    return step('partitions', title, 'unknown', 'The start-up (BOOT) partition could not be opened on this computer.', null, details)
  }
  if (mountedGames < gamesParts.length) {
    return step('partitions', title, 'unknown', 'A games partition could not be opened on this computer.', null, details)
  }
  return step('partitions', title, 'fine', 'The start-up and games partitions are there and can be read.', null, details)
}

function gamesStep(listing: PartitionListing | null, state: 'absent' | 'unreadable' | 'ok'): CheckStep {
  const title = 'Games'
  if (state === 'absent') return step('games', title, 'unknown', 'No games partition was found, so games were not counted.')
  if (state === 'unreadable' || listing === null) {
    return step('games', title, 'unknown', 'The games partition could not be read, so games were not counted.')
  }
  const perConsole = new Map<string, { name: string; games: number }>()
  for (const game of listing.games) {
    const entry = perConsole.get(game.consoleFolder) ?? { name: game.consoleName, games: 0 }
    entry.games++
    perConsole.set(game.consoleFolder, entry)
  }
  const rows = [...perConsole.values()].sort((a, b) => b.games - a.games || a.name.localeCompare(b.name))
  const details = rows.map((r) => `${safe(r.name, 40)}: ${r.games}`)
  const total = listing.games.length
  if (listing.notes.length > 0) {
    return step(
      'games',
      title,
      'unknown',
      'Some game folders could not be read, so this count may be low.',
      null,
      details
    )
  }
  if (total === 0) {
    return step('games', title, 'fine', 'No games on this card yet. Empty console folders are not a fault.')
  }
  const consoles = rows.length === 1 ? 'console' : 'consoles'
  return step('games', title, 'fine', `${total} games in ${rows.length} ${consoles}.`, null, details)
}

function savesStep(listing: PartitionListing | null, state: 'absent' | 'unreadable' | 'ok'): CheckStep {
  const title = 'Saves'
  if (state !== 'ok' || listing === null) {
    return step('saves', title, 'unknown', 'Saves could not be counted, because the games could not be read.')
  }
  const withSave = listing.games.filter((g) => g.hasSave)
  if (withSave.length === 0) return step('saves', title, 'fine', 'No saves found on this card. That is fine for a new card.')
  const consoles = new Set(withSave.map((g) => g.consoleFolder)).size
  return step('saves', title, 'fine', `Saves found for ${withSave.length} games in ${consoles} consoles.`)
}

async function freeSpaceStep(boot: Partition | undefined, bootState: 'absent' | 'unreadable' | 'ok', games: Partition | null): Promise<CheckStep> {
  const title = 'Free space'
  const target = games ?? (bootState === 'ok' && boot?.mountPath ? boot : null)
  if (!target?.mountPath) return step('free-space', title, 'unknown', 'Free space could not be measured, because no partition could be opened.')
  const info = await statfs(target.mountPath).catch(() => null)
  if (!info) return step('free-space', title, 'unknown', 'Free space could not be measured on this computer.')
  const free = Number(info.bavail) * Number(info.bsize)
  if (!Number.isFinite(free)) return step('free-space', title, 'unknown', 'Free space could not be measured on this computer.')
  const where = target === games ? 'the games partition' : 'the start-up partition'
  if (free < LOW_SPACE_BYTES) {
    return step(
      'free-space',
      title,
      'look',
      `Only ${Math.round(free / MB)} MB is free on ${where}.`,
      'Free up space on the Games tab before you add games.'
    )
  }
  return step('free-space', title, 'fine', `${gigabytes(free)} free on ${where}.`)
}

/** Lines for the window and the report. Ticks are optional: the window keeps them, and the saved report copies them. */
export function reportText(result: CheckUpResult, options: { ticks: Partial<Record<string, boolean>>; now: Date }): string {
  const lines: string[] = []
  lines.push('RetroMaxxed card check-up')
  lines.push(`Made on ${day(options.now.toISOString())}.`)
  lines.push('')
  // Problems first, so a failed backup or a wrong chip is the first thing read.
  for (const warning of result.warnings) lines.push(warning)
  if (result.warnings.length > 0) lines.push('')
  lines.push('Steps')
  result.steps.forEach((s, i) => {
    lines.push(`${i + 1}. ${s.title}: ${VERDICT_WORD[s.verdict]}`)
    lines.push(`   ${s.sentence}`)
    if (s.action) lines.push(`   Next: ${s.action}`)
    for (const d of s.details) lines.push(`   - ${d}`)
  })
  lines.push('')
  const ticked = HANDHELD_CHECKS.filter((c) => options.ticks[c] === true).length
  lines.push(`Your own answers (${ticked} of ${HANDHELD_CHECKS.length} ticked). This app cannot test these, so they are not checked:`)
  for (const check of HANDHELD_CHECKS) lines.push(`  [${options.ticks[check] === true ? 'x' : ' '}] ${check}`)
  lines.push('')
  lines.push(GENUINE_NOTE)
  // Private details, such as anything that looks like a key, are left out line by line.
  return cleanLines(lines.join('\n') + '\n').text
}

/** Checks a ticks object from the window. Accepts only known names with true or false. Throws otherwise. */
export function readTicks(value: unknown): Partial<Record<string, boolean>> {
  if (value === undefined) return {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Bad ticks')
  const out: Partial<Record<string, boolean>> = {}
  for (const [key, flag] of Object.entries(value)) {
    if (!(HANDHELD_CHECKS as readonly string[]).includes(key) || typeof flag !== 'boolean') throw new Error('Bad ticks')
    out[key] = flag
  }
  return out
}
