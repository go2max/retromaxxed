/**
 * The black screen helper (issue #71). Looks at a card and says what is most likely wrong and how sure we are.
 * It only reads. It never changes the card, and it never offers a hardware file for a board it can't identify.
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
  | 'unreadable'
  | 'other-chip'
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
}

/** Everything diagnose needs. Filled in by gatherEvidence, or by tests. */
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
 * Checks that the start-up files boot.ini loads are on the card. Only reads.
 * A card with no boot.ini at all reports iniPresent false and nothing missing.
 */
export async function checkStartUpFiles(bootFolder: string): Promise<StartUpCheck> {
  const names = await readdir(bootFolder).catch(() => [] as string[])
  const iniName = names.find((n) => n.toLowerCase() === 'boot.ini')
  if (!iniName) return { iniPresent: false, missing: [] }
  const bytes = await readFile(join(bootFolder, iniName)).catch(() => null)
  if (!bytes || bytes.byteLength > MAX_INI_BYTES) return { iniPresent: true, missing: [] }
  const missing: string[] = []
  for (const name of startUpNames(bytes.toString('utf8'))) {
    if (!(await fileExists(bootFolder, name))) missing.push(name)
  }
  return { iniPresent: true, missing }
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
        "Software can't repair a card that the computer can't read. The card, its reader or the card itself may be failing.",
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
        { text: 'If you have a backup of this card from before, the Hardware files tab can put back its files.', screen: 'files' }
      ]
    })
  }

  if (e.startUp.missing.length > 0) {
    const missing = e.startUp.missing
    const backupHas = e.backup !== null && missing.every((m) => e.backup!.hashes.has(m.toLowerCase()))
    return finish(e, {
      cause: 'missing-files',
      sureness: 'sure',
      headline: 'The start-up file list asks for files that are not on the card.',
      explanation: [`boot.ini loads ${names(missing)}, but ${missing.length === 1 ? 'it is' : 'they are'} not on the card.`],
      steps: [
        ...(backupHas
          ? [{ text: `Hardware files tab: put back the copy from your backup of ${e.backup!.date}. The file on the card is kept.`, screen: 'files' as const }]
          : [boardStep(e, first)])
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
        ...(e.backup && damaged.every((d) => e.backup!.hashes.has(d.name.toLowerCase()))
          ? [{ text: `Hardware files tab: put back the copy from your backup of ${e.backup.date}.`, screen: 'files' as const }]
          : [boardStep(e, first)])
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
    return finish(e, {
      cause: 'changed',
      sureness: 'likely',
      headline: 'A hardware file is not the same as in your backup.',
      explanation: [
        `${names(changed.map((d) => d.name))} differs from the copy in your backup of ${e.backup.date}. If the picture worked before, this change is the likely cause.`
      ],
      steps: [{ text: `Hardware files tab: put back the copy from your backup of ${e.backup.date}. The file on the card is kept.`, screen: 'files' }]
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

  return finish(e, {
    cause: 'healthy',
    sureness: 'sure',
    headline: 'The card looks healthy.',
    explanation: [
      'The start-up files are all there and readable, and they match a screen we know. Nothing has been changed.',
      e.recent === 'nothing'
        ? 'You said nothing was copied recently, so the cause is most likely outside the card.'
        : 'The cause is most likely outside the card.'
    ],
    steps: [
      ...(e.symptom === 'logo-then-black' || e.symptom === 'sound-only'
        ? [{ text: 'Logs tab: look for lines that show why a program did not start.', screen: 'logs' as const }]
        : [])
    ]
  })
}

/** The hardware-files step. Offers a board only when the card's own folders identify one. */
function boardStep(e: Evidence, first: DtbFile | undefined, same?: LibraryFile[]): Step {
  const matches = same ?? (first ? e.library.filter((l) => sameList(l.compatible, first.compatible)) : [])
  const boards = [...new Set(matches.map((m) => m.board))]
  if (boards.length === 1) {
    return {
      text: `Hardware files tab: choose ${boards[0]}, but only if the board printed inside your handheld is ${boards[0]}.`,
      screen: 'files'
    }
  }
  if (boards.length > 1) {
    return {
      text: 'Hardware files tab: several boards on this card share these files. Choose the one printed on the board inside your handheld.',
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

/** Adds the notes that every result carries: the symptom, the clone warning and the card warning. */
function finish(e: Evidence, result: Omit<Diagnosis, 'warnings' | 'explanation'> & { explanation?: string[] }): Diagnosis {
  const explanation = [...(result.explanation ?? [])]
  const note = SYMPTOM_NOTE[e.symptom]
  if (note && result.cause !== 'unreadable' && !explanation.includes(note)) explanation.push(note)
  if (e.recent === 'new-image' && result.cause !== 'healthy') {
    explanation.push('You put a new image on the card recently. A new image often needs its matching hardware file.')
  }
  const steps: Step[] = [...result.steps]
  if (result.cause !== 'healthy' && result.cause !== 'unreadable') {
    if (steps.some((s) => s.screen === 'files')) steps.unshift({ text: 'Back up the card first, on the Backup tab.', screen: 'backup' })
    steps.push({ text: 'If the card still fails, try the original card that came with the handheld, to tell a card problem from a handheld one.', screen: null })
  } else {
    steps.push({ text: 'If the original card also fails, a dead battery, screen or handheld is more likely. Software cannot repair those.', screen: null })
  }
  const warnings = [CAUTION]
  if (e.cloneHint || e.screen.mayBeClone) {
    warnings.push('This screen is used in clones. Some V20 clones are reported to risk permanent speaker damage under arkos4clone, so check the board before you use that image.')
  }
  return { ...result, explanation, steps, warnings }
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

  const startUp = bootFolder && bootReadable ? await checkStartUpFiles(bootFolder) : { iniPresent: false, missing: [] }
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
