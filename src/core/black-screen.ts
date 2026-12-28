/**
 * The black screen helper (issue #71). Looks at a card and says what is most likely wrong, and how sure we are.
 * It only reads. It never changes the card, and it never offers a hardware file for a board it can't identify.
 *
 * The card can't tell us which screen the handheld has. So a complete card is never called healthy:
 * a file for the wrong screen is the commonest cause of a black screen, and it looks complete.
 *
 * The fixes themselves happen on other screens of the app: Hardware files, Backup and Logs.
 */
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readDtb } from './dtb'
import { dtbsNamedInBootIni } from './identify'
import { listModels } from './models'
import { bootFileHashes, listBackups } from './backup'
import { findBootPartition, scanCard } from './scan'
import type { CardReport, ChipResult, Drive, DtbFile, ScreenResult } from './types'

export const SYMPTOMS = ['nothing', 'logo-then-black', 'sound-only', 'blinking-light'] as const
export type Symptom = (typeof SYMPTOMS)[number]

export const RECENT_CHANGES = ['copied-files', 'new-image', 'nothing', 'not-sure'] as const
export type RecentChange = (typeof RECENT_CHANGES)[number]

export type Cause =
  | 'healthy'
  | 'complete'
  | 'unreadable'
  | 'other-chip'
  | 'no-start-list'
  | 'unchecked-start-up'
  | 'missing-files'
  | 'no-hardware-file'
  | 'damaged-file'
  | 'conflict'
  | 'changed'
  | 'panel-mismatch'
  | 'unknown-screen'

export type Sureness = 'sure' | 'likely' | 'possible'

/** Which screen of the app does the next step. Null for a step that is only advice. */
export type StepScreen = 'files' | 'backup' | 'logs' | null

export interface Step {
  text: string
  screen: StepScreen
}

export interface Diagnosis {
  cause: Cause
  sureness: Sureness
  headline: string
  explanation: string[]
  steps: Step[]
  warnings: string[]
  /** True when nothing above fits the card: the result offers the help bundle (#77). */
  helpBundle: boolean
}

/** One hardware file inside a model folder on the card (dtb/<group>/<board>/), read for its names. */
export interface LibraryFile {
  board: string
  compatible: string[]
  screenKey: string | null
}

/** What the start-up partition asks for, compared with what is on the card. */
export interface StartUpCheck {
  iniPresent: boolean
  /** Names boot.ini loads on lines that are not commented out, that are not on the card. As written in boot.ini. */
  missing: string[]
  /** When there is no boot.ini: another start-up file we do not read (extlinux/extlinux.conf or boot.scr), else null. */
  otherStart: string | null
}

/** Everything diagnose needs. Filled in by checkBlackScreen, or by tests. */
export interface Evidence {
  symptom: Symptom
  recent: RecentChange
  bootReadable: boolean
  dtbs: DtbFile[]
  chip: ChipResult
  screen: ScreenResult
  cloneHint: string | null
  startUp: StartUpCheck
  /** The owner's latest complete backup: its date and its start-up files' hashes, keyed by lower-case name. */
  backup: { date: string; hashes: Map<string, string> } | null
  library: LibraryFile[]
}

/** Largest boot.ini we read. Real files are a few hundred bytes. */
const MAX_INI_BYTES = 64 * 1024
const MAX_DTB_BYTES = 4 * 1024 * 1024
/** A load line names its file last: `load mmc 1:1 ${dtb_loadaddr} rk3326-r35s-linux.dtb`. */
const LOAD_LINE = /^\s*load\s+\S+\s+\S+\s+\S+\s+(\S+)/i
const PLAIN_PATH = /^[\w.+\-/]+$/
/**
 * Ramdisk names are not checked. Many real images name uInitrd in boot.ini but do not ship it, and still start.
 */
const RAMDISK = /initrd/i

/** The file names boot.ini loads on its active lines. Variables and parent folders are skipped. */
export function startUpNames(iniText: string): string[] {
  const names = new Map<string, string>()
  for (const line of iniText.split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue
    const match = LOAD_LINE.exec(line)
    const name = match?.[1]?.replace(/^["']|["']$/g, '')
    if (name && PLAIN_PATH.test(name) && !name.includes('..') && !name.startsWith('/')) {
      names.set(name.toLowerCase(), name)
    }
  }
  for (const name of dtbsNamedInBootIni(iniText)) if (!names.has(name)) names.set(name, name)
  return [...names.values()]
}

/** Is there a regular file at this relative path, matching names without case? Links and folders at the end don't count. */
async function fileExists(folder: string, relative: string): Promise<boolean> {
  const parts = relative.split('/').filter(Boolean)
  let here = folder
  for (const [i, part] of parts.entries()) {
    const entries = await readdir(here, { withFileTypes: true }).catch(() => null)
    const hit = entries?.find((e) => e.name.toLowerCase() === part.toLowerCase())
    if (!hit) return false
    here = join(here, hit.name)
    if (i === parts.length - 1) {
      const info = await lstat(here).catch(() => null)
      return info?.isFile() === true
    }
  }
  return false
}

/**
 * Checks that the start-up files boot.ini loads are on the card, and whether a card without boot.ini starts some other way.
 * Only reads. Other start-up types (extlinux/extlinux.conf, boot.scr) are noted by name only, not read.
 */
export async function checkStartUpFiles(bootFolder: string): Promise<StartUpCheck> {
  const names = await readdir(bootFolder).catch(() => [] as string[])
  const iniName = names.find((n) => n.toLowerCase() === 'boot.ini')
  if (!iniName) {
    let otherStart: string | null = null
    if (await fileExists(bootFolder, 'extlinux/extlinux.conf')) otherStart = 'extlinux/extlinux.conf'
    else if (await fileExists(bootFolder, 'boot.scr')) otherStart = 'boot.scr'
    return { iniPresent: false, missing: [], otherStart }
  }
  const bytes = await readFile(join(bootFolder, iniName)).catch(() => null)
  if (!bytes || bytes.byteLength > MAX_INI_BYTES) return { iniPresent: true, missing: [], otherStart: null }
  const missing: string[] = []
  for (const name of startUpNames(bytes.toString('utf8'))) {
    if (!(await fileExists(bootFolder, name))) missing.push(name)
  }
  return { iniPresent: true, missing, otherStart: null }
}

/**
 * Reads the hardware files in each model folder on the card (dtb/<group>/<board>/) for their names and screens.
 * Only reads. Folders and files that are links, or too big, are skipped.
 */
export async function readLibrary(bootFolder: string, screenKeys: string[]): Promise<LibraryFile[]> {
  const folders = await listModels(bootFolder, screenKeys).catch(() => [])
  const found: LibraryFile[] = []
  for (const folder of folders) {
    const dir = join(bootFolder, ...folder.folder.split('/'))
    const names = await readdir(dir).catch(() => [] as string[])
    for (const name of names.filter((n) => n.toLowerCase().endsWith('.dtb') && !n.startsWith('._'))) {
      const path = join(dir, name)
      const info = await lstat(path).catch(() => null)
      if (!info?.isFile() || info.size > MAX_DTB_BYTES) continue
      const bytes = await readFile(path).catch(() => null)
      const parsed = bytes ? readDtb(bytes) : null
      if (parsed) found.push({ board: folder.board, compatible: parsed.compatible, screenKey: parsed.screenKey })
    }
  }
  return found
}

function sameList(a: string[], b: string[]): boolean {
  return a.length > 0 && a.length === b.length && a.every((value, i) => value === b[i])
}

function names(list: string[]): string {
  return list.join(', ')
}

function activeNames(e: Evidence): string[] {
  return e.dtbs.filter((d) => d.active).map((d) => d.name)
}

/**
 * The step that puts back a backed-up file. The app cannot copy a start-up file back for you: the card's start-up
 * partition has no undo yet. So this says which file, which backup, and how to do it by hand, keeping the file on the card.
 * The backup may hold the wrong file too, so it says when to trust it.
 */
function restoreStep(backupDate: string, files: string[], missing = false): Step {
  const which = files.length > 0 ? files.join(', ') : 'the start-up files'
  const keep = files.length > 0 ? `${files[0]}.old` : 'a .old copy'
  return {
    text: `Copy ${which} by hand from your backup of ${backupDate}, if the picture worked when you made that backup. ${missing ? '' : `First rename the file on the card to keep it (for example ${keep}). `}The app cannot do this step for you yet.`,
    screen: 'backup'
  }
}

/** Works out the most likely cause from the evidence. Pure: no reading, no writing. */
export function diagnose(e: Evidence): Diagnosis {
  const inUse = e.dtbs.filter((d) => d.active)
  const considered = inUse.length > 0 ? inUse : e.dtbs
  const first = considered[0]

  if (!e.bootReadable) {
    return finish(e, {
      cause: 'unreadable',
      sureness: 'sure',
      headline: "The start-up part of the card can't be read.",
      explanation: [
        "Software can't repair a card that the computer can't read. The card, its reader or the card itself may be failing."
      ],
      steps: [
        { text: 'Take the card out and put it back in, then press Check again.', screen: null },
        { text: 'Try the original card that came with the handheld. If it starts, the problem is with this card.', screen: null },
        { text: 'If it still cannot be read, copy anything you can reach from the games part with the Backup tab.', screen: 'backup' }
      ]
    })
  }

  if (e.chip.chip === 'other') {
    return finish(e, {
      cause: 'other-chip',
      sureness: 'sure',
      headline: 'The start-up files on this card are for a different chip.',
      explanation: [
        `The card's hardware files name ${e.chip.found ?? 'another chip'}. A card made for another handheld will not start this one.`
      ],
      steps: [
        { text: 'Use the card that came with this handheld, or an image made for its board.', screen: null },
        ...(e.backup ? [restoreStep(e.backup.date, e.startUp.missing.length > 0 ? e.startUp.missing : activeNames(e), e.startUp.missing.length > 0)] : [])
      ]
    })
  }

  if (!e.startUp.iniPresent) {
    if (e.startUp.otherStart) {
      return finish(e, {
        cause: 'unchecked-start-up',
        sureness: 'possible',
        headline: 'This card starts in a way this check does not read.',
        explanation: [
          `The card uses ${e.startUp.otherStart} to start. This check reads only boot.ini, so it cannot say whether the start-up files are complete.`
        ],
        steps: [{ text: 'Try the original card that came with the handheld. If it starts, the problem is with this card.', screen: null }]
      })
    }
    return finish(e, {
      cause: 'no-start-list',
      sureness: 'sure',
      headline: 'This card has no start-up list yet.',
      explanation: [
        'The handheld reads boot.ini to find its start-up files. Without it, the handheld cannot start from this card until a model is chosen.'
      ],
      steps: [boardStep(e, first)]
    })
  }

  // Ramdisk names are left out: a missing uInitrd does not stop many real images from starting.
  const missing = e.startUp.missing.filter((m) => !RAMDISK.test(m))
  if (missing.length > 0) {
    return finish(e, {
      cause: 'missing-files',
      sureness: 'sure',
      headline: 'The start-up file list asks for files that are not on the card.',
      explanation: [`boot.ini loads ${names(missing)}, but ${missing.length === 1 ? 'it is' : 'they are'} not on the card.`],
      steps: [
        ...(e.backup && missing.every((m) => e.backup!.hashes.has(m.toLowerCase())) ? [restoreStep(e.backup.date, missing, true)] : [boardStep(e, first)])
      ]
    })
  }

  if (considered.length === 0) {
    return finish(e, {
      cause: 'no-hardware-file',
      sureness: 'sure',
      headline: 'There is no hardware file (.dtb) on the card.',
      explanation: ['The handheld uses this file to learn which screen it has, so it cannot start its screen without one.'],
      steps: [boardStep(e, undefined)]
    })
  }

  const damaged = considered.filter((d) => !d.readable)
  if (damaged.length > 0) {
    return finish(e, {
      cause: 'damaged-file',
      sureness: 'likely',
      headline: 'A hardware file on the card cannot be read.',
      explanation: [`${names(damaged.map((d) => d.name))} may be damaged. A damaged file can leave the screen off.`],
      steps: [
        ...(e.backup && damaged.every((d) => e.backup!.hashes.has(d.name.toLowerCase())) ? [restoreStep(e.backup.date, damaged.map((d) => d.name))] : [boardStep(e, first)])
      ]
    })
  }

  if (e.screen.status === 'conflict') {
    return finish(e, {
      cause: 'conflict',
      sureness: 'likely',
      headline: 'The hardware files in use are for different screens.',
      explanation: ['Two files in use hold start-up commands for different screens. A file for the wrong screen was probably copied in.'],
      steps: [boardStep(e, first)]
    })
  }

  const changed = considered.filter((d) => {
    const was = e.backup?.hashes.get(d.name.toLowerCase())
    return was !== undefined && was !== d.sha256
  })
  if (changed.length > 0 && e.backup) {
    const changedNames = changed.map((d) => d.name)
    return finish(e, {
      cause: 'changed',
      sureness: 'likely',
      headline: changed.length === 1 ? 'A start-up file is not the same as in your backup.' : 'Start-up files are not the same as in your backup.',
      explanation: [
        `${changed.length === 1 ? 'This file is' : 'These files are'} different from your backup of ${e.backup.date}: ${names(changedNames)}. If the picture worked when you made that backup, this change is the likely cause.`
      ],
      steps: [restoreStep(e.backup.date, changedNames)]
    })
  }

  if (first && first.screenKey && first.compatible.length > 0) {
    const same = e.library.filter((l) => sameList(l.compatible, first.compatible))
    const withScreens = same.filter((l) => l.screenKey !== null)
    if (withScreens.length > 0 && !withScreens.some((l) => l.screenKey === first.screenKey)) {
      return finish(e, {
        cause: 'panel-mismatch',
        sureness: 'likely',
        headline: 'The start-up file is for a different screen from the boards on this card.',
        explanation: [
          `${first.name} uses a screen that none of the board folders on this card with the same name use. A file for the wrong screen is the likely cause.`
        ],
        steps: [boardStep(e, first, same)]
      })
    }
  }

  if (e.screen.status === 'unknown') {
    return finish(e, {
      cause: 'unknown-screen',
      sureness: 'possible',
      headline: "We don't know which screen this start-up file is for.",
      explanation: ["This file is not one we know yet, so we can't say whether it fits your screen."],
      steps: [boardStep(e, first)]
    })
  }

  // Every file in use is the same as in the owner's backup. A new or copied image, or a sound or logo symptom, still
  // points at the card or the screen settings, so those are not called healthy.
  const sameAsBackup = e.backup !== null && considered.every((d) => e.backup!.hashes.get(d.name.toLowerCase()) === d.sha256)
  const suspicious = e.recent === 'new-image' || e.recent === 'copied-files' || e.symptom === 'logo-then-black' || e.symptom === 'sound-only'
  if (sameAsBackup && !suspicious) {
    return finish(e, {
      cause: 'healthy',
      sureness: 'likely',
      headline: 'Nothing looks wrong here.',
      explanation: [
        `The start-up files in use are the same as in your backup of ${e.backup!.date}, and they all read.`,
        'The card cannot tell us which screen the handheld has, so this does not prove the screen fits. Nothing on the card was changed.'
      ],
      steps: [{ text: 'If the handheld still shows nothing, a dead battery, a dead screen or a dead handheld is possible. Software cannot repair those.', screen: null }]
    })
  }

  return completeResult(e, first, sameAsBackup)
}

/**
 * Every file is there and reads, and the screen is one we know. That is not proof that it fits the handheld:
 * the card cannot tell which screen the handheld has. So it is called complete, not healthy, unless it matches the owner's backup.
 */
function completeResult(e: Evidence, first: DtbFile | undefined, sameAsBackup: boolean): Diagnosis {
  const panel = e.screen.panel ?? 'a screen with no panel number'
  const models = e.screen.models.length > 0 ? e.screen.models.join(', ') : 'handhelds we have no name for'
  const explanation = [`The start-up file in use is for ${panel}, used in ${models}.`]
  if (first) {
    const boards = [
      ...new Set(e.library.filter((l) => sameList(l.compatible, first.compatible)).map((l) => l.board))
    ]
    if (boards.length > 0) explanation.push(`The board folders on this card name ${boards.join(', ')} for this file.`)
  }
  explanation.push(
    'This does not prove the file fits your handheld. The card cannot tell us which screen the handheld has, and a file for the wrong screen looks complete.'
  )

  const wrongScreenLikely = e.recent === 'new-image' || e.recent === 'copied-files' || e.symptom === 'logo-then-black' || e.symptom === 'sound-only'
  const steps: Step[] = [{ text: 'Try the original card that came with the handheld. If it starts, the problem is with this card.', screen: null }]
  if (wrongScreenLikely) {
    steps.push(
      e.backup && !sameAsBackup
        ? { ...restoreStep(e.backup.date, activeNames(e)), text: `A file for the wrong screen is the most likely cause here. ${restoreStep(e.backup.date, activeNames(e)).text}` }
        : { ...boardStep(e, first), text: `A file for the wrong screen is the most likely cause here. ${boardStep(e, first).text}` }
    )
  }
  steps.push({ text: 'Charge the battery fully, then try again.', screen: null })
  steps.push({ text: 'Only then, if nothing changes, a dead battery, a dead screen or a dead handheld is possible. Software cannot repair those.', screen: null })

  return finish(e, {
    cause: 'complete',
    sureness: 'possible',
    headline: 'The start-up files are complete.',
    explanation,
    steps
  })
}

/** The hardware-files step. Offers a board only when the card's own folders identify one. */
function boardStep(e: Evidence, first: DtbFile | undefined, same?: LibraryFile[]): Step {
  const matches = same ?? (first ? e.library.filter((l) => sameList(l.compatible, first.compatible)) : [])
  const boards = [...new Set(matches.map((m) => m.board))]
  if (boards.length === 1) {
    return {
      text: `Hardware tab: choose ${boards[0]}, but only if the board printed inside your handheld is ${boards[0]}.`,
      screen: 'files'
    }
  }
  if (boards.length > 1) {
    return {
      text: 'Hardware tab: several boards on this card share these files. Choose the one printed on the board inside your handheld.',
      screen: 'files'
    }
  }
  return {
    text: "We can't tell which board you have from this card, so no hardware file is offered. Check the board inside, or send a device report.",
    screen: null
  }
}

const SYMPTOM_NOTE: Record<Symptom, string | null> = {
  nothing: 'A dead battery, a dead screen or a dead card looks the same as this. Software cannot tell them apart.',
  'logo-then-black': 'A logo means the handheld started, so the card is being read. The screen settings are a likely reason the picture stops.',
  'sound-only': 'Sound with no picture points more at the screen settings than at the card.',
  'blinking-light': 'A blinking light can mean a low battery. Charge it fully first. Software cannot fix a dead battery.'
}

const CAUTION = 'Do not format the card. If Windows offers to format it, click Cancel.'

/** Adds the notes every result carries: the symptom, the clone warning and the card warning. Complete results carry their own steps. */
function finish(e: Evidence, result: Omit<Diagnosis, 'warnings' | 'explanation' | 'helpBundle'> & { explanation?: string[] }): Diagnosis {
  const explanation = [...(result.explanation ?? [])]
  const note = SYMPTOM_NOTE[e.symptom]
  if (note && result.cause !== 'unreadable' && !explanation.includes(note)) explanation.push(note)
  const cardLooksFine = result.cause === 'complete' || result.cause === 'healthy'
  if (e.recent === 'new-image' && !cardLooksFine) {
    explanation.push('You put a new image on the card recently. A new image often needs its matching hardware file.')
  }
  const steps: Step[] = [...result.steps]
  if (result.cause === 'unreadable') {
    steps.push({ text: 'If the original card also fails, a dead battery, screen or handheld is more likely. Software cannot repair those.', screen: null })
  } else if (!cardLooksFine) {
    if (steps.some((s) => s.screen === 'files')) steps.unshift({ text: 'Back up the card first, on the Backup tab.', screen: 'backup' })
    steps.push({ text: 'If the card still fails, try the original card that came with the handheld, to tell a card problem from a handheld one.', screen: null })
  }
  const warnings = [CAUTION]
  if (e.cloneHint || e.screen.mayBeClone) {
    warnings.push('This screen is used in clones. Some V20 clones are reported to risk permanent speaker damage under arkos4clone, so check the board before you use that image.')
  }
  const helpBundle = result.cause === 'complete' || result.cause === 'unknown-screen' || result.cause === 'unchecked-start-up'
  return { ...result, explanation, steps, warnings, helpBundle }
}

/** Reads a card and the owner's backup, then diagnoses. Only reads. */
export async function checkBlackScreen(
  drive: Drive,
  vault: string,
  input: { symptom: Symptom; recent: RecentChange }
): Promise<{ diagnosis: Diagnosis; report: CardReport }> {
  const report = await scanCard(drive)
  const boot = await findBootPartition(drive)
  const bootFolder = boot?.mountPath ?? null
  const bootReadable = bootFolder !== null && !report.notes.includes("The start-up partition couldn't be read.")

  const startUp: StartUpCheck =
    bootFolder && bootReadable ? await checkStartUpFiles(bootFolder) : { iniPresent: false, missing: [], otherStart: null }
  const screenKeys = report.dtbs.flatMap((d) => (d.screenKey ? [d.screenKey] : []))
  const library = bootFolder && bootReadable ? await readLibrary(bootFolder, screenKeys) : []

  const latest = (await listBackups(vault)).find((b) => b.complete)
  const hashes = latest ? await bootFileHashes(vault, latest.name) : null
  const backup = latest && hashes ? { date: latest.created.slice(0, 10), hashes } : null

  const diagnosis = diagnose({
    symptom: input.symptom,
    recent: input.recent,
    bootReadable,
    dtbs: report.dtbs,
    chip: report.chip,
    screen: report.screen,
    cloneHint: report.cloneHint,
    startUp,
    backup,
    library
  })
  return { diagnosis, report }
}
