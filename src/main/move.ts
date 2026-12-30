/**
 * IPC handlers for "Move to a new system". The window sends only ids, choices and the typed word. Folders and files
 * come from dialogs here, and every card is looked up again here before anything changes.
 *
 * Practice: the sample card is the old card. Its new cards, image, saved folder and writer are made here, in
 * temporary folders. The writer is a fake: it writes progress and a result file for the job, and changes only the
 * practice folders. Real cards never reach the fake, and practice cards never reach the real helper or real eject.
 */
import { linkAfterWrite } from '../core/save-vault'
import { app, BrowserWindow, dialog, ipcMain, powerSaveBlocker, shell, type OpenDialogOptions, type WebContents } from 'electron'
import { appendFile, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { createBackup, listBackups } from '../core/backup'
import { applyBootRestore, planBootRestore, type BootRestoreOutcome, type BootRestorePreview } from '../core/boot-restore'
import { finishModelFiles, snapshotModelFiles } from '../core/changes'
import { bringOver, cardIdentity, isReadyForGames, NO_ROOM_TEXT, planBring, planSave, saveToComputer, type BringSource, type CopyProgress, type GamesBring, type ReadyState } from '../core/bring-over'
import { gamesCardRef, gamesCardVerdict, gamesPartitionOf } from '../core/games-card'
import { gamesPartitions } from '../core/scan'
import { addToLedger, type LedgerEntry } from '../core/ledger'
import { listDrives } from '../core/drives'
import { ejectDrive } from '../core/eject'
import { assertNoFlash, cancelFlash, defaultFlashDeps, FLASHING_ENABLED, planFlash, startFlash, type FlashDeps, type FlashPlan, type FlashRequest } from '../core/flash'
import { jobPaths } from '../core/flash/job'
import type { CommandRunner } from '../core/flash/platform'
import { registerDownloadHandlers } from './download-ipc'
import { checkImage, compareTyped, hashFile, refuseTyped, rolesToHash, ToolUnavailableError, type CheckProgress, type ComputedFile, type HashOutcome } from '../core/os-image'
import { hashGate, sameFile } from '../core/hash-gate'
import { blockedText, type CheckResult } from '../core/computer-check'
import { onlyOf, roomShortOf, validChoice } from '../core/copy-choice'
import { checkThisComputer, lookFolder, lookPower, lookUsedGames } from './computer-check'
import { findBootPartition, scanBoot, scanCard } from '../core/scan'
import { identifyChip } from '../core/identify'
import { suggestSystems, SYSTEMS } from '../core/systems'
import { decideSystemFill, PRACTICE_BOARD } from '../core/system-fill'
import { applyModel, describeDifferences, listModels, pickModel, planModel, type ModelOutcome } from '../core/models'
import { makeDtb, SAMPLE_PANEL_INIT } from '../core/sample'
import type { FlashOutcome, FlashProgress, ImageCheck, PartitionInImage, SystemInfo } from '../core/move-types'
import type { BackupOutcome, CardReport, Drive, EjectOutcome, Partition } from '../core/types'
import {
  canGoTo,
  findGamesCard,
  findNewCard,
  findOldCard,
  forgetNewCard,
  HandheldChipView,
  isOldCard,
  localDateText,
  newMoveState,
  UNKNOWN_HANDHELD,
  readMoveState,
  verdictFor,
  viewOf,
  type CardRef,
  type CopyChoice,
  type CardVerdict,
  type ImageRecord,
  type MoveState,
  type MoveView,
  type OldCardRecord
} from './move-state'

/** The app's own card lookups and busy flag. Passed in by index.ts, so this file doesn't import it back. */
export interface MoveHost {
  /** A real card by id, looked up again now. For the sample card, the sample. Null when it is not there. */
  findCard(id: string): Promise<Drive | null>
  /** True when the card's file-list check says don't write. Changes that copy into a card ask it first. */
  writeBlocked(drive: Drive): Promise<boolean>
  /** The same card with its games partition found, for backups. */
  findBackupDrive(id: string): Promise<Drive | null>
  /** Takes the app's one "busy" slot. False when another job has it. */
  claimBusy(): boolean
  releaseBusy(): void
  /** Where ledgers and backups go for a real card. */
  vaultFor(drive: Drive): string | null
}

/** A failure the window shows in plain words. */
type Fail = { status: 'failed'; why: string }
/** A step that can't go ahead, with the words for the person. Nothing was changed. */
type Refused = { status: 'refused'; text: string }
const fail = (why: string): Fail => ({ status: 'failed', why })
const isFail = (v: unknown): v is Fail => typeof v === 'object' && v !== null && (v as { status?: unknown }).status === 'failed' && typeof (v as { why?: unknown }).why === 'string'

const SAMPLE_ID = 'sample'
const RUFUS_URL = 'https://rufus.ie/'
const TYPED_WORD = 'ERASE'
/** Written to the history when the read-back was skipped. Never says the card was checked or verified. */
const NOT_CHECKED_REASON = 'Written. Not checked: the card was not read back, so nothing shows it matches the image.'
const MAX_CARDS = 60
const PROGRESS = 'move:progress'

let stateLock: Promise<unknown> = Promise.resolve()
/** The one job that can be paused or cancelled: a copy, a check, or a write's pre-launch. */
let currentAbort: AbortController | null = null
/** The comparison of a typed hash with the file, if one is running. Stopped by the same Cancel button as the check. */
let hashAbort: AbortController | null = null
/** True while a move step or a hash check runs. The update check waits for it. */
export function moveReading(): boolean {
  return currentAbort !== null || hashAbort !== null
}

function serial<T>(run: () => Promise<T>): Promise<T> {
  const next = stateLock.then(run)
  stateLock = next.catch(() => undefined)
  return next
}

const isPractice = (driveId: unknown): boolean => driveId === SAMPLE_ID

function statePath(practice: boolean): string {
  return join(app.getPath('userData'), practice ? 'move-practice.json' : 'move-progress.json')
}

async function loadState(practice: boolean): Promise<MoveState | null> {
  try {
    const state = readMoveState(JSON.parse(await readFile(statePath(practice), 'utf8')))
    // A practice flow never runs as a real one, or the other way round.
    return state?.practice === practice ? state : null
  } catch {
    return null
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  await writeFile(temp, JSON.stringify(value, null, 2), 'utf8')
  await rename(temp, path)
}

/** Changes the saved flow. Calls run one at a time, so one step can't overwrite another. */
function updateState(practice: boolean, change: (state: MoveState) => void | Promise<void>): Promise<MoveState | null> {
  return serial(async () => {
    const state = await loadState(practice)
    if (!state) return null
    await change(state)
    state.updatedAt = new Date().toISOString()
    await writeJson(statePath(practice), state)
    return state
  })
}

function settingsPath(): string {
  return join(app.getPath('userData'), 'move-settings.json')
}

async function cardWritingAllowed(): Promise<boolean> {
  try {
    return (JSON.parse(await readFile(settingsPath(), 'utf8')) as { allowCardWriting?: unknown }).allowCardWriting === true
  } catch {
    return false
  }
}

function workFolder(): string {
  return join(app.getPath('userData'), 'move-work')
}

function downloadsFolder(): string {
  try {
    return app.getPath('downloads')
  } catch {
    return join(homedir(), 'Downloads')
  }
}

/* ---------- Practice: fake new cards, image, folders and writer ---------- */

interface Practice {
  root: string
  /** Each practice card by its disk-shaped id. Mutated by the fake write and first start. */
  cards: Map<string, { drive: Drive; dir: string }>
  saved: string
  vault: string
}

let practiceWorld: Promise<Practice> | null = null

/** Disk-shaped ids that pass the same checks as real ones. The fake writer never touches a device. */
function practiceIds(): [string, string, string, string] {
  if (process.platform === 'win32') return ['\\\\.\\PHYSICALDRIVE97', '\\\\.\\PHYSICALDRIVE98', '\\\\.\\PHYSICALDRIVE95', '\\\\.\\PHYSICALDRIVE94']
  if (process.platform === 'darwin') return ['/dev/disk97', '/dev/disk98', '/dev/disk95', '/dev/disk94']
  return ['/dev/sdy', '/dev/sdx', '/dev/sdw', '/dev/sdv']
}

async function makePracticeCard(root: string, id: string, name: string, size: number, filled: boolean): Promise<{ drive: Drive; dir: string }> {
  const dir = join(root, 'cards', id.replace(/\W+/g, '_'))
  let partitions: Partition[] = [{ label: 'SMALL', filesystem: 'FAT32', size: null, mountPath: null }]
  if (filled) {
    const old = join(dir, 'old-files')
    await mkdir(old, { recursive: true })
    for (const file of ['practice-notes.txt', 'practice-old-file-1.bin', 'practice-old-file-2.bin']) {
      await writeFile(join(old, file), 'practice only')
    }
    partitions = [{ label: 'OLD-FILES', filesystem: 'FAT32', size: 1_000_000_000, mountPath: old }]
  }
  return { drive: { id, name, size, bus: 'usb', removable: true, system: false, partitions }, dir }
}

/** An empty games card for the practice run: one exFAT partition named ROMS2, with no start-up part. */
async function makePracticeGamesCard(root: string, id: string, name: string, size: number): Promise<{ drive: Drive; dir: string }> {
  const dir = join(root, 'cards', id.replace(/\W+/g, '_'))
  const games = join(dir, 'ROMS2')
  await mkdir(games, { recursive: true })
  return { drive: { id, name, size, bus: 'usb', removable: true, system: false, partitions: [{ label: 'ROMS2', filesystem: 'exFAT', size: size - 16_000_000, mountPath: games }] }, dir }
}

function getPractice(): Promise<Practice> {
  practiceWorld ??= (async () => {
    const root = await mkdtemp(join(tmpdir(), 'rk3326-move-practice-'))
    const [a, b, c, d] = practiceIds()
    const cards = new Map<string, { drive: Drive; dir: string }>()
    cards.set(a, await makePracticeCard(root, a, 'Practice card', 16_000_000_000, true))
    cards.set(b, await makePracticeCard(root, b, 'Practice small card', 2_000_000_000, false))
    cards.set(c, await makePracticeGamesCard(root, c, 'Practice games card', 8_000_000_000))
    // A second empty games card, a different size, so the person has a real choice between two (as with two new cards).
    cards.set(d, await makePracticeGamesCard(root, d, 'Practice second games card', 4_000_000_000))
    return { root, cards, saved: join(root, 'saved-games'), vault: join(root, 'backups') }
  })()
  return practiceWorld
}

/** Removes the practice folders. Called when the app quits. */
export async function cleanupMovePractice(): Promise<void> {
  if (!practiceWorld) return
  const world = await practiceWorld.catch(() => null)
  practiceWorld = null
  if (world) await rm(world.root, { recursive: true, force: true }).catch(() => undefined)
}

/** A 3 MB practice image with the partition layout of a real image. Made once. */
async function practiceImagePath(): Promise<string> {
  const path = join(workFolder(), 'Practice image.img')
  if (!existsSync(path)) {
    await mkdir(workFolder(), { recursive: true })
    const bytes = Buffer.alloc(3 * 1024 * 1024)
    const entry = (at: number, type: number, start: number, sectors: number) => {
      bytes[at + 4] = type
      bytes.writeUInt32LE(start, at + 8)
      bytes.writeUInt32LE(sectors, at + 12)
    }
    entry(446, 0x0c, 2048, 1024)
    entry(462, 0x83, 4096, 1024)
    bytes[510] = 0x55
    bytes[511] = 0xaa
    await writeFile(path, bytes)
  }
  return path
}

/** What a finished practice write leaves on the practice card: a start-up part with a first-start marker. */
async function practiceWrote(dir: string, card: Drive): Promise<void> {
  const root = join(dir, 'written')
  const boot = join(root, 'BOOT')
  const games = join(root, 'EASYROMS')
  await rm(root, { recursive: true, force: true })
  const r36s = join(boot, 'dtb', 'r36s', 'R36S-Plus-V20')
  const clone = join(boot, 'dtb', 'clone', 'R36H-clone')
  await mkdir(r36s, { recursive: true })
  await mkdir(clone, { recursive: true })
  await mkdir(games, { recursive: true })
  // The device table and the boot-image folders the engine expects on a new card. Practice files only.
  await mkdir(join(boot, 'dtb', 'images', '640'), { recursive: true })
  await mkdir(join(boot, 'dtb', 'images', '720'), { recursive: true })
  await writeFile(join(boot, 'dtb', 'r36_devices.ini'), '# practice only\n')
  await writeFile(join(boot, 'dtb', 'images', '720', 'practice-logo.txt'), 'practice only\n')
  await writeFile(join(boot, 'dtb', 'images', '640', 'practice-logo.txt'), 'practice only\n')
  await writeFile(join(boot, 'firstboot.sh'), '# practice only\n')
  await writeFile(join(r36s, 'boot.ini'), 'load mmc 1:1 ${dtb_loadaddr} rk3326-r36s.dtb\n')
  await writeFile(join(r36s, 'rk3326-r36s.dtb'), makeDtb('Practice R36S Plus', ['practice,handheld', 'rockchip,rk3326'], { panelInit: SAMPLE_PANEL_INIT }))
  await writeFile(join(clone, 'boot.ini'), 'load mmc 1:1 ${dtb_loadaddr} rk3326-r36h.dtb\n')
  await writeFile(join(clone, 'rk3326-r36h.dtb'), makeDtb('Practice R36H', ['practice,handheld', 'rockchip,rk3326']))
  card.partitions = [
    { label: 'BOOT', filesystem: 'FAT32', size: 117_000_000, mountPath: boot },
    { label: 'EASYROMS', filesystem: 'ext4', size: 100_000_000, mountPath: games }
  ]
}

/** The practice first start: removes the marker, grows the games part, and adds console folders. */
async function practiceFirstStart(card: Drive): Promise<void> {
  const boot = card.partitions.find((p) => p.label === 'BOOT')?.mountPath
  const games = card.partitions.find((p) => p.label === 'EASYROMS')?.mountPath
  if (boot) await rm(join(boot, 'firstboot.sh'), { force: true })
  if (games) for (const folder of ['nes', 'snes', 'gba']) await mkdir(join(games, folder), { recursive: true })
  card.partitions = card.partitions.map((p) => (p.label === 'EASYROMS' ? { ...p, filesystem: 'exFAT', size: 2_000_000_000 } : p))
}

/** The fake writer. It writes progress lines and a result file for the job, the way the helper does, and changes practice folders only. */
function practiceRunner(world: Practice): CommandRunner {
  return async (_file, args, options) => {
    const jobFile = args[args.length - 1]!
    const paths = jobPaths(dirname(jobFile))
    const job = JSON.parse(readFileSync(jobFile, 'utf8')) as { token: string; targetId: string; imageSize: number; verify: boolean }
    const cancelled = () => existsSync(paths.cancel) || options.signal?.aborted === true
    const finish = (result: object) => writeFile(paths.result, JSON.stringify({ token: job.token, ...result }))
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

    for (const stage of ['preparing', 'writing', 'checking'] as const) {
      for (let step = 1; step <= 4; step++) {
        if (cancelled()) {
          await finish({ status: 'failed', outcome: { status: 'failed', reason: 'cancelled', cardTouched: stage !== 'preparing' } })
          return { stdout: '', stderr: '' }
        }
        await appendFile(paths.progress, JSON.stringify({ token: job.token, stage, done: step, total: 4 }) + '\n')
        await pause(350)
      }
      if (stage === 'writing' && process.env.RK3326_STUDIO_PRACTICE_FAIL === 'write') {
        await finish({ status: 'failed', outcome: { status: 'failed', reason: 'other', cardTouched: true } })
        return { stdout: '', stderr: '' }
      }
    }
    const entry = world.cards.get(job.targetId)
    if (entry) await practiceWrote(entry.dir, entry.drive)
    await finish({ status: 'done', bytes: job.imageSize, checked: job.verify })
    return { stdout: '', stderr: '' }
  }
}

/* ---------- Which drives a card action may use ---------- */

interface CardSet {
  /** Every drive the flow can see: the computer's, or the practice set. */
  all(): Promise<Drive[]>
  /** One card by id, looked up again now. */
  one(id: string): Promise<Drive | null>
}

async function cardSet(host: MoveHost, practice: boolean): Promise<CardSet> {
  if (!practice) return { all: () => listDrives(), one: (id) => host.findCard(id) }
  const world = await getPractice()
  const sample = await host.findCard(SAMPLE_ID)
  const list = (): Drive[] => [...(sample ? [sample] : []), ...[...world.cards.values()].map((c) => c.drive)]
  return {
    all: async () => list(),
    one: async (id) => (id === SAMPLE_ID ? sample : (world.cards.get(id)?.drive ?? null))
  }
}

function refOf(drive: Drive): CardRef {
  return { id: drive.id, name: drive.name, size: drive.size, partitions: drive.partitions }
}

async function protectedPaths(practice: boolean): Promise<string[]> {
  // Practice cards are folders under the temporary folder, so the usual protected folders don't apply to them.
  return practice ? [] : [homedir(), tmpdir(), dirname(process.execPath)]
}

/** The flash engine's dependencies: real for real cards, the fake writer for practice. */
async function flashDeps(practice: boolean, helperPath: string, all: () => Promise<Drive[]>): Promise<FlashDeps> {
  if (!practice) return defaultFlashDeps(helperPath)
  const world = await getPractice()
  const jobRoot = join(tmpdir(), 'rk3326-move-practice-jobs')
  await mkdir(jobRoot, { recursive: true })
  return {
    enabled: true,
    platform: process.platform,
    listDrives: async () => all(),
    runner: practiceRunner(world),
    execPath: process.execPath,
    helperPath,
    jobRoot,
    protectedPaths: []
  }
}

/** The old card, looked up now by its size and layout. See findOldCard. */
async function oldCardNow(host: MoveHost, state: MoveState): Promise<Drive | null> {
  const set = await cardSet(host, state.practice)
  const found = findOldCard(state, await set.all())
  return found ? set.one(found.id) : null
}

/**
 * Reads the chip of the old card's start-up part, without writing anything. `remember` is false when the read itself
 * failed, so a failed read never replaces an earlier answer.
 */
async function readChipNow(old: Drive): Promise<{ view: HandheldChipView; remember: boolean }> {
  try {
    const boot = await findBootPartition(old)
    if (!boot?.mountPath) {
      return {
        view: { chip: 'unknown', found: null, evidence: ["The handheld's card has no start-up part that can be read, so its chip can't be checked."], readOn: null },
        remember: false
      }
    }
    const { dtbs } = await scanBoot(boot.mountPath)
    return { view: { ...identifyChip(dtbs), readOn: null }, remember: true }
  } catch {
    return {
      view: { chip: 'unknown', found: null, evidence: ["The handheld's card could not be read, so its chip can't be checked."], readOn: null },
      remember: false
    }
  }
}

/** Saves the answer in the flow's state, unless it is already saved for today. Tied to the old card the flow holds. */
async function rememberChip(practice: boolean, view: HandheldChipView): Promise<void> {
  const readOn = localDateText(new Date())
  const current = (await loadState(practice))?.handheldChip
  if (current && current.chip === view.chip && current.found === view.found && current.readOn === readOn && current.evidence.join('\n') === view.evidence.join('\n')) return
  await updateState(practice, (s) => {
    s.handheldChip = { chip: view.chip, found: view.found, evidence: view.evidence, readOn }
  })
}

/**
 * The chip the handheld's own card (the old card) is for. This is the chip that matters for a new system; the blank new
 * card says nothing about the handheld. When the old card is here it is read now and remembered. When it is out, the
 * remembered answer is used and its date is given. Unknown only when it was never read.
 */
async function handheldChipNow(host: MoveHost, state: MoveState): Promise<HandheldChipView> {
  const old = await oldCardNow(host, state)
  if (old) {
    const { view, remember } = await readChipNow(old)
    if (remember) await rememberChip(state.practice, view)
    return view
  }
  const memory = state.handheldChip
  if (!memory) return UNKNOWN_HANDHELD
  return { chip: memory.chip, found: memory.found, evidence: memory.evidence, readOn: memory.readOn }
}

/** The new card, looked up now: the one the flow last wrote, never the old card. See findNewCard. */
async function newCardNow(host: MoveHost, state: MoveState): Promise<Drive | null> {
  if (!state.written) return null
  const set = await cardSet(host, state.practice)
  const found = findNewCard(state, await set.all())
  const drive = found ? await set.one(found.id) : null
  // Looked up twice, so checked twice: a card swapped in between must not be taken for the new one.
  return drive && findNewCard(state, [drive]) ? drive : null
}

/** The games card, looked up now, checked again now. Its one partition is what the copy writes to. */
type GamesTarget =
  | { status: 'ok'; drive: Drive; partition: Partition }
  | { status: 'not-plugged' }
  | { status: 'ambiguous' }
  | { status: 'refused'; text: string }

async function gamesTargetNow(host: MoveHost, state: MoveState): Promise<GamesTarget> {
  const set = await cardSet(host, state.practice)
  const found = findGamesCard(state, await set.all())
  if (found.status === 'ambiguous') return { status: 'ambiguous' }
  if (found.status === 'none') return { status: 'not-plugged' }
  const drive = await set.one(found.drive.id)
  // Looked up twice, so checked twice: a card swapped in between must not be taken for the saved one.
  if (!drive || findGamesCard(state, [drive]).status !== 'one') return { status: 'not-plugged' }
  const verdict = await gamesCardVerdict(drive, state.oldCard, state.written?.card ?? null)
  if (!verdict.ok) return { status: 'refused', text: verdict.text }
  const partition = gamesPartitionOf(drive)
  if (!partition) return { status: 'refused', text: 'The games card must have one partition that can be opened.' }
  return { status: 'ok', drive, partition }
}

/** What the games target means for the copy: the old and written cards, for the check the engine makes itself. */
function gamesBringFor(state: MoveState): GamesBring {
  return { old: state.oldCard, written: state.written?.card ?? null }
}

function chosenSystem(state: MoveState): SystemInfo | null {
  return SYSTEMS.find((s) => s.id === state.systemId) ?? null
}

/** The old card's id as the flash engine must see it. The practice card has no disk, so it gets a disk-shaped id that no practice card uses. */
function sourceIdFor(state: MoveState, old: Drive | null): string {
  if (!state.practice) return old?.id ?? state.oldCard.id
  if (process.platform === 'win32') return '\\\\.\\PHYSICALDRIVE96'
  if (process.platform === 'darwin') return '/dev/disk96'
  return '/dev/sdz'
}

function requestFor(state: MoveState, drive: Drive, system: SystemInfo, old: Drive | null): FlashRequest {
  const image = state.image!
  const imageCheck: ImageCheck = { ok: true, path: image.path, size: image.size, sha256: image.sha256, sha1: image.sha1, partitions: image.partitions }
  // The old card is always passed, from the flow's record, so it can't be written even when it is out of the reader.
  const source = { id: sourceIdFor(state, old), size: (old ?? state.oldCard).size ?? 0, partitions: (old ?? state.oldCard).partitions }
  return {
    target: { id: drive.id, name: drive.name, size: drive.size ?? 0, partitions: drive.partitions },
    image: imageCheck,
    sourceCard: source,
    minCardBytes: system.minCardBytes
  }
}

function isChildOf(child: string, parent: string): boolean {
  const rel = relative(parent, child)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

async function countTopLevel(path: string | null): Promise<number | null> {
  if (!path) return null
  try {
    return (await readdir(path)).length
  } catch {
    return null
  }
}

async function ledger(practice: boolean, host: MoveHost, drive: Drive | null, entry: Omit<LedgerEntry, 'when' | 'appVersion'>): Promise<void> {
  if (!drive) return
  const vault = practice ? (await getPractice()).vault : host.vaultFor(drive)
  await addToLedger(drive, vault, { ...entry, when: new Date(), appVersion: app.getVersion() }).catch(() => undefined)
}

function outcomeWords(outcome: FlashOutcome): string {
  if (outcome.status === 'done') return outcome.checked ? 'Written.' : NOT_CHECKED_REASON
  if (outcome.status === 'declined') return 'Permission was not given. The card was not touched.'
  if (outcome.status === 'refused') return 'The card was refused before anything changed.'
  return outcome.cardTouched ? 'The write stopped part-way. The card needs writing again.' : 'The write stopped before the card changed.'
}

/** The old card's in-use hardware file, read for comparing handheld folders. Null when the old card isn't here. */
async function oldCardDtb(old: Drive | null): Promise<Uint8Array | null> {
  const boot = old ? await findBootPartition(old) : undefined
  if (!boot?.mountPath) return null
  const { dtbs } = await scanBoot(boot.mountPath)
  const active = dtbs.find((d) => d.active) ?? dtbs[0]
  if (!active) return null
  try {
    return new Uint8Array(await readFile(join(boot.mountPath, active.name)))
  } catch {
    return null
  }
}

/** The plan as the window sees it. The target's name and size are for the screen; no path is sent. */
function bringPlanView(source: BringSource, plan: Awaited<ReturnType<typeof planBring>>, target: { name: string; size: number | null } | null) {
  return {
    status: 'ok' as const,
    from: source.kind,
    target,
    files: plan.files,
    bytes: plan.bytes,
    existing: plan.existing,
    freeBytes: plan.freeBytes,
    tooBig: plan.tooBig,
    refusal: plan.refusal,
    leftOut: plan.leftOut,
    problems: plan.problems
  }
}

/** What the copy takes from the old card. The check uses the planned size once a choice is planned. */
function choiceOf(state: MoveState): CopyChoice {
  return state.copy.choice ?? { mode: 'all' }
}

/** The console folder names on the old card's games partitions. Only folders are listed; nothing is read inside them. */
async function consoleFoldersOf(old: Drive): Promise<string[]> {
  const names = new Set<string>()
  for (const part of gamesPartitions(old)) {
    if (!part.mountPath) continue
    const entries = await readdir(part.mountPath, { withFileTypes: true }).catch(() => [])
    for (const e of entries) if (e.isDirectory() && !e.name.startsWith('.')) names.add(e.name)
  }
  return [...names].sort((a, b) => a.localeCompare(b))
}

/**
 * The room check for a copy folder: null when the folder's disk has room for what the copy takes now, else the words
 * for the person. The need is the planned size when planned, else the used space on the old card's games partitions.
 */
async function copyRoomFor(host: MoveHost, state: MoveState, practice: boolean, folder: string): Promise<string | null> {
  const look = await lookFolder('copy', folder)
  const old = await oldCardNow(host, state)
  const need = state.copy.plannedBytes ?? (await lookUsedGames(old))
  if (need === null || look.freeBytes === null) return null
  if (!roomShortOf(need, look.freeBytes)) return null
  return blockedText('copy', "that folder's disk", need, look.freeBytes)
}

/* ---------- Registration ---------- */

/** Registers every move:* handler. The returned cleanup removes the practice folders on quit. */
/**
 * The check for one card and the flow's state. The copy's need is an estimate: the used space on the old card's games
 * partitions (planning the copy would read every file and can't be stopped, so it isn't done here). A finished copy
 * needs no space.
 */
function checkFor(host: MoveHost, state: MoveState | null, practice: boolean, driveId: string, onUpdate: (r: CheckResult) => void): Promise<CheckResult> {
  const folder = state?.copy.folder ?? null
  const copyDone = state !== null && (state.copy.done || state.copy.skipped)
  return checkThisComputer(
    {
      copyFolder: folder,
      copyDone,
      copyPlanned: state?.copy.plannedBytes ?? null,
      // Looked up only when the look runs, so the page's first answer never waits for the card.
      usedGames: async () => lookUsedGames(await (await cardSet(host, practice)).one(driveId)),
      downloadFolder: downloadsFolder(),
      unpackFolder: workFolder(),
      imageHere: state?.image != null
    },
    onUpdate
  )
}

/** One "Check this computer" run per card. The window asks again while a run is still looking. */
interface CheckRun {
  latest: CheckResult
  finished: boolean
}
const checkRuns = new Map<string, CheckRun>()

export function registerMoveHandlers(host: MoveHost, helperPath: string): { cleanup: () => Promise<void> } {
  const viewFor = async (state: MoveState | null, practice: boolean): Promise<MoveView | null> => {
    if (!state) return null
    const old = await oldCardNow(host, state)
    return viewOf(state, await cardWritingAllowed(), FLASHING_ENABLED, old !== null, await handheldChipNow(host, state))
  }

  /** Runs one card job in the busy slot. The job's own pause handle is set inside. */
  const run = async <T>(job: () => Promise<T>): Promise<T | Fail> => {
    if (!host.claimBusy()) return fail('busy')
    try {
      assertNoFlash()
      return await job()
    } catch (error) {
      return fail(error instanceof ToolUnavailableError ? 'tool' : 'other')
    } finally {
      currentAbort = null
      host.releaseBusy()
    }
  }

  ipcMain.handle('move:view', async (_e, driveId: unknown): Promise<MoveView | null> => {
    const practice = isPractice(driveId)
    return viewFor(await loadState(practice), practice)
  })

  // Starts a flow from the card now in the reader, or returns the flow already in progress.
  ipcMain.handle('move:begin', async (_e, driveId: unknown): Promise<{ status: 'ok'; view: MoveView } | { status: 'not-arkos' } | { status: 'gone' }> => {
    if (typeof driveId !== 'string') return { status: 'gone' }
    const practice = isPractice(driveId)
    const existing = await loadState(practice)
    if (existing) return { status: 'ok', view: (await viewFor(existing, practice))! }
    const drive = await (await cardSet(host, practice)).one(driveId)
    if (!drive) return { status: 'gone' }
    // Quick: sizes are not counted here (the copy step counts them), so the first answer comes soon even on a full card.
    const report: CardReport = await scanCard(drive, practice, { quick: true })
    if (report.system.family !== 'arkos-family') return { status: 'not-arkos' }
    const oldCard: OldCardRecord = {
      ...refOf(drive),
      identity: await cardIdentity(drive),
      screenKeys: report.dtbs.map((d) => d.screenKey).filter((k): k is string => k !== null),
      // The practice card's model name is made up, so practice doesn't pretend to know a real board.
      // The practice card reports the sample board only. A real card reads its own board and never this one.
      board: practice ? PRACTICE_BOARD : (report.dtbs.find((d) => d.active)?.model ?? null),
      report
    }
    const state = newMoveState(practice, oldCard, new Date())
    await serial(() => writeJson(statePath(practice), state))
    return { status: 'ok', view: (await viewFor(state, practice))! }
  })

  // Clears the saved flow only. Files already copied to the computer are not touched.
  ipcMain.handle('move:start-over', async (_e, driveId: unknown): Promise<boolean> => {
    await serial(() => rm(statePath(isPractice(driveId)), { force: true }))
    return true
  })

  ipcMain.handle('move:go', async (_e, driveId: unknown, step: unknown): Promise<MoveView | null> => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state || typeof step !== 'number' || !canGoTo(state, step)) return viewFor(state, practice)
    return viewFor(await updateState(practice, (s) => void (s.step = step)), practice)
  })

  /* Step 1: copy games and saves to this computer */

  ipcMain.handle('move:copy-choose', async (event, driveId: unknown): Promise<MoveView | Refused | null> => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state || state.copy.done) return viewFor(state, practice)
    if (practice) {
      const world = await getPractice()
      await mkdir(world.saved, { recursive: true })
      return viewFor(await updateState(practice, (s) => void (s.copy.folder = world.saved)), practice)
    }
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options: OpenDialogOptions = { title: 'Choose a folder on this computer for your games and saves', properties: ['openDirectory', 'createDirectory'] }
    const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
    const folder = picked.filePaths[0]
    if (picked.canceled || !folder) return viewFor(state, practice)
    // The chosen disk is checked again here, before the folder is kept. A folder without room is not kept.
    const room = await copyRoomFor(host, state, practice, folder)
    if (room) return { status: 'refused', text: room }
    return viewFor(await updateState(practice, (s) => {
      s.copy.folder = folder
      s.copy.plannedBytes = null
    }), practice)
  })

  /** The console folders on the old card, by name as the card has them. The window shows these for a choice. */
  ipcMain.handle('move:copy-consoles', async (_e, driveId: unknown): Promise<string[] | null> => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state) return null
    const old = await oldCardNow(host, state)
    return old ? consoleFoldersOf(old) : null
  })

  /** What the copy takes: everything, only the saves, or the consoles picked. Checked against the card, then planned. */
  ipcMain.handle('move:copy-choice', async (_e, driveId: unknown, raw: unknown): Promise<MoveView | Fail | null> => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state || state.copy.done) return viewFor(state, practice)
    const old = await oldCardNow(host, state)
    if (!old) return fail('old-missing')
    const choice = validChoice(raw, await consoleFoldersOf(old))
    if (!choice) return fail('bad-choice')
    const planned = state.copy.folder
      ? await planSave(old, state.copy.folder, { otherDrives: await (await cardSet(host, practice)).all(), only: onlyOf(choice) })
      : null
    return viewFor(
      await updateState(practice, (s) => {
        s.copy.choice = choice
        s.copy.plannedBytes = planned && planned.refusal === null ? planned.bytes : null
      }),
      practice
    )
  })

  ipcMain.handle('move:copy-plan', async (_e, driveId: unknown) => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state?.copy.folder) return null
    const old = await oldCardNow(host, state)
    if (!old) return { status: 'old-missing' as const }
    const plan = await planSave(old, state.copy.folder, { otherDrives: await (await cardSet(host, practice)).all(), only: onlyOf(choiceOf(state)) })
    await updateState(practice, (s) => void (s.copy.plannedBytes = plan.refusal === null ? plan.bytes : null))
    return {
      status: 'ok' as const,
      files: plan.files,
      bytes: plan.bytes,
      existing: plan.existing,
      freeBytes: plan.freeBytes,
      tooBig: plan.tooBig,
      refusal: plan.refusal,
      notes: plan.notes,
      setAside: plan.setAside
    }
  })

  ipcMain.handle('move:copy-start', async (event, driveId: unknown): Promise<MoveView | Fail | Refused> => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state?.copy.folder) return fail('no-folder')
    const old = await oldCardNow(host, state)
    if (!old) return fail('old-missing')
    const folder = state.copy.folder
    // Checked again just before the copy: the room is said before anything starts, never found out in the middle.
    const plan = await planSave(old, folder, { otherDrives: await (await cardSet(host, practice)).all(), only: onlyOf(choiceOf(state)) })
    if (plan.refusal === NO_ROOM_TEXT) return { status: 'refused', text: plan.refusal }
    const result = await run(async () => {
      const controller = new AbortController()
      currentAbort = controller
      const outcome = await saveToComputer(old, folder, {
        signal: controller.signal,
        otherDrives: await (await cardSet(host, practice)).all(),
        only: onlyOf(choiceOf(state)),
        onProgress: (p: CopyProgress) => sendTo(event.sender, { kind: 'copy', ...p })
      })
      if (outcome.status === 'done') {
        await updateState(practice, (s) => void (s.copy = { ...s.copy, done: true, copied: outcome.copied, problems: outcome.problems.slice(0, 50) }))
      }
      return outcome
    })
    if (isFail(result)) return result
    return viewFor(await loadState(practice), practice) as Promise<MoveView>
  })

  ipcMain.handle('move:copy-skip', async (_e, driveId: unknown): Promise<MoveView | null> => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state || state.copy.done) return viewFor(state, practice)
    return viewFor(await updateState(practice, (s) => void (s.copy.skipped = true)), practice)
  })

  // Pausing stops the current copy, check or write's pre-launch. Carrying on runs it again: what is already there is kept.
  // The Cancel button on the check and compare steps. Stops the running check or comparison; nothing is kept.
  ipcMain.handle('move:cancel-job', (): boolean => {
    const running = [currentAbort, hashAbort].filter((c): c is AbortController => c !== null)
    for (const c of running) c.abort()
    return running.length > 0
  })

  ipcMain.handle('move:job-pause', (): boolean => {
    if (!currentAbort) return false
    currentAbort.abort()
    return true
  })

  ipcMain.handle('move:backup', async (event, driveId: unknown): Promise<BackupOutcome | Fail | null> => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state) return null
    const old = await oldCardNow(host, state)
    if (!old) return fail('old-missing')
    const drive = practice ? old : await host.findBackupDrive(old.id)
    if (!drive) return fail('old-missing')
    const vault = practice ? (await getPractice()).vault : host.vaultFor(drive)
    if (!vault) return fail('other')
    const result = await run(() => createBackup(drive, vault, (p) => sendTo(event.sender, { kind: 'backup', ...p })))
    return result as BackupOutcome | Fail
  })

  /* Step 2: a system */

  ipcMain.handle('move:systems', async (_e, driveId: unknown) => {
    const state = await loadState(isPractice(driveId))
    if (!state) return null
    // The speaker warning is added only when the card's signs point to a V20 clone (issue #5).
    const v20 = state.oldCard.report.board?.v20Clone === true
    return {
      board: state.oldCard.board,
      systems: suggestSystems(state.oldCard.report, state.oldCard.board).map((s) => ({
        system: v20 ? { ...s.system, warnings: [...s.system.warnings, ...s.system.cloneWarnings] } : s.system,
        reason: s.reason,
        confirmed: s.confirmed,
        boards: s.boards
      }))
    }
  })

  ipcMain.handle('move:choose-system', async (_e, driveId: unknown, systemId: unknown): Promise<MoveView | null> => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state || typeof systemId !== 'string' || !SYSTEMS.some((s) => s.id === systemId)) return viewFor(state, practice)
    return viewFor(
      await updateState(practice, (s) => {
        if (s.systemId !== systemId) {
          // An image, its practice run and any new card belong to one system. Changing the system starts them again.
          s.image = null
          s.practiceOk = null
          forgetNewCard(s)
        }
        s.systemId = systemId
        // The person chose it: it is theirs now, so a later board change never clears it.
        s.systemFrom = null
      }),
      practice
    )
  })

  // Fills in step 2 when the app can tell which system suits this card (Do it for me only). The window sends only the
  // card id: the board, the choice and the answer are all read here, so a wrong value from the window can't reach the state.
  ipcMain.handle('move:fill-system', async (_e, driveId: unknown): Promise<MoveView | null> => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state) return viewFor(state, practice)
    const board = state.oldCard.board
    const decision = decideSystemFill({
      board,
      systemId: state.systemId,
      filledFrom: state.systemFrom ?? null,
      suggestions: suggestSystems(state.oldCard.report, board)
    })
    if (!decision.clear && !decision.fill) return viewFor(state, practice)
    return viewFor(
      await updateState(practice, (s) => {
        if (decision.clear) {
          // As for a new choice: an image, its practice run and a new card belong to one system.
          s.systemId = null
          s.systemFrom = null
          s.image = null
          s.practiceOk = null
          forgetNewCard(s)
        }
        if (decision.fill) {
          s.systemId = decision.fill.systemId
          s.systemFrom = decision.fill.board
        }
      }),
      practice
    )
  })

  // Only the release page or the guide of a listed system. The address comes from data/systems.json, never from the window.
  ipcMain.handle('move:open-link', async (_e, systemId: unknown, which: unknown): Promise<boolean> => {
    const system = SYSTEMS.find((s) => s.id === systemId)
    if (!system || (which !== 'releases' && which !== 'guide')) return false
    await shell.openExternal(which === 'releases' ? system.releases : system.guide)
    return true
  })

  ipcMain.handle('move:open-rufus', (): Promise<void> => shell.openExternal(RUFUS_URL))

  /* Step 3: the downloaded file */

  /** Checks an image file. Returns the result the window needs; the record is kept for the write. */
  const checkChosen = async (event: { sender: WebContents }, path: string, practice: boolean) => {
    const state = await loadState(practice)
    if (!state) return { status: 'failed' as const, reason: 'other' as const }
    const controller = new AbortController()
    const result = await run(async () => {
      currentAbort = controller
      return checkImage(path, workFolder(), {
        signal: controller.signal,
        onProgress: (p: CheckProgress) => sendTo(event.sender, { kind: 'image', ...p })
      })
    })
    if (isFail(result)) return { status: 'failed' as const, reason: result.why === 'tool' ? ('tool' as const) : ('other' as const) }
    if (!result.ok) return result.reason === 'cancelled' ? { status: 'cancelled' as const } : { status: 'refused' as const, reason: result.reason }
    return { status: 'checked' as const, view: await recordCheckedImage(practice, result, path) }
  }

  /** Keeps a checked image in the move state. Used by a chosen file and by a download alike. */
  const recordCheckedImage = async (practice: boolean, result: Extract<ImageCheck, { ok: true }>, original: string) => {
    const state = await loadState(practice)
    const previous = state?.image
    if (previous && previous.path !== previous.original && isChildOf(previous.path, workFolder())) {
      await rm(dirname(previous.path), { recursive: true, force: true }).catch(() => undefined)
    }
    const mtimeMs = await stat(result.path).then((st) => st.mtimeMs, () => undefined)
    const record: ImageRecord = {
      path: result.path,
      original,
      name: original.split(/[\\/]/).pop() ?? 'image',
      size: result.size,
      sha256: result.sha256,
      sha1: result.sha1,
      partitions: result.partitions as PartitionInImage[],
      practice,
      mtimeMs
    }
    const saved = await updateState(practice, (s) => {
      s.image = record
      s.practiceOk = null
      // Results for the previous file don't carry over to this one.
      s.hashCheck = null
      s.uncheckedOk = null
      forgetNewCard(s)
    })
    return { status: 'checked' as const, view: await viewFor(saved, practice) }
  }

  ipcMain.handle('move:pick-image', async (event, driveId: unknown) => {
    const practice = isPractice(driveId)
    if (practice) return { status: 'failed' as const, reason: 'other' as const }
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options: OpenDialogOptions = {
      title: 'Choose the file you downloaded',
      properties: ['openFile'],
      filters: [
        { name: 'System images', extensions: ['img', 'xz', 'gz', 'zip', '7z'] },
        { name: 'All files', extensions: ['*'] }
      ]
    }
    const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
    const path = picked.filePaths[0]
    if (picked.canceled || !path) return { status: 'cancelled' as const }
    return checkChosen(event, path, false)
  })

  ipcMain.handle('move:practice-image', async (event, driveId: unknown) => {
    if (!isPractice(driveId)) return { status: 'failed' as const, reason: 'other' as const }
    return checkChosen(event, await practiceImagePath(), true)
  })

  // Compares a typed or pasted hash with the file it belongs to. Each file is read once, with progress, and can be stopped.
  // The busy flag is not held while reading: a comparison can take minutes.
  ipcMain.handle('move:hash-check', async (event, driveId: unknown, typed: unknown): Promise<HashOutcome | null> => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    const system = state ? chosenSystem(state) : null
    if (!state?.image || !system || typeof typed !== 'string') return null
    const image = state.image
    const published = system.publishedHash?.kind ?? null
    const of = system.publishedHash?.of ?? null
    const early = refuseTyped(typed, published)
    if (early) return early
    const roles = rolesToHash(of, image.original === image.path)
    const controller = new AbortController()
    hashAbort = controller
    const files: ComputedFile[] = []
    try {
      for (const role of roles) {
        const path = role === 'image' ? image.path : image.original
        const hashes = await hashFile(path, controller.signal, (done, total) =>
          sendTo(event.sender, { kind: 'image', stage: 'hashing', done, total })
        )
        if (hashes === 'cancelled') {
          return { status: 'nothing-to-compare', algorithm: null, matched: null, note: 'The check was stopped. Nothing was kept.', warning: null, computed: [] }
        }
        files.push({ role, name: basename(path), hashes })
      }
    } catch {
      return { status: 'nothing-to-compare', algorithm: null, matched: null, note: "The file couldn't be read, so there is nothing to compare. Choose the file again.", warning: null, computed: [] }
    } finally {
      hashAbort = null
    }
    const outcome = compareTyped(typed, published, of, files)
    if (outcome.status !== 'nothing-to-compare') {
      const status = outcome.status === 'matches' ? 'matches' : outcome.status === 'does-not-match' ? 'does-not-match' : null
      if (status) {
        await updateState(practice, (s) => {
          if (s.image?.sha256 === image.sha256) s.hashCheck = { imageSha256: image.sha256, status, outcome }
        })
      }
    }
    return outcome
  })

  // The person ticks that they go on without a check. Unticking takes it back.
  ipcMain.handle('move:acknowledge-unchecked', async (_e, driveId: unknown, on: unknown): Promise<MoveView | null> => {
    if (typeof on !== 'boolean') return null
    const practice = isPractice(driveId)
    const saved = await updateState(practice, (s) => {
      if (s.image) s.uncheckedOk = on ? s.image.sha256 : null
    })
    return saved ? ((await viewFor(saved, practice)) as MoveView) : null
  })

  /* Step 4: write the new card */

  ipcMain.handle('move:allow-writing', async (_e, on: unknown): Promise<boolean> => {
    if (typeof on !== 'boolean') return false
    await serial(() => writeJson(settingsPath(), { allowCardWriting: on }))
    return on
  })

  // Every card with its verdict. The verdict uses the same checks as the write.
  ipcMain.handle('move:cards', async (_e, driveId: unknown) => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state) return null
    const drives = await (await cardSet(host, practice)).all()
    const system = chosenSystem(state)
    const protectedList = await protectedPaths(practice)
    const cards = await Promise.all(
      drives.slice(0, MAX_CARDS).map(async (drive) => {
        let verdict: CardVerdict | null = null
        if (state.image && system) {
          // An empty card of the same size gets its own reason from verdictFor.
          verdict =
            isOldCard(state, drive) && drive.partitions.length > 0
              ? { ok: false, reason: 'This is your old card. It stays exactly as it is.' }
              : verdictFor(drive, drives, state.image, state.oldCard, system.minCardBytes, protectedList, process.platform)
        }
        const partitions = await Promise.all(
          drive.partitions.map(async (p) => ({
            label: p.label,
            filesystem: p.filesystem,
            size: p.size,
            mounted: p.mountPath !== null,
            files: await countTopLevel(p.mountPath)
          }))
        )
        return { id: drive.id, name: drive.name, size: drive.size, isOld: isOldCard(state, drive), verdict, partitions }
      })
    )
    return { cards }
  })

  // The practice run for one card: a dry run that changes nothing. A pass is needed before the write, for this card and this image.
  ipcMain.handle('move:practice-run', async (_e, driveId: unknown, cardId: unknown): Promise<FlashPlan | Fail | null> => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state?.image || typeof cardId !== 'string') return null
    const result = await run(async () => {
      const set = await cardSet(host, practice)
      const all = await set.all()
      const drive = await set.one(cardId)
      const system = chosenSystem(state)
      if (!drive || !system || isOldCard(state, drive)) return fail('no-card')
      const plan = await planFlash(requestFor(state, drive, system, await oldCardNow(host, state)), await flashDeps(practice, helperPath, async () => all))
      await updateState(practice, (s) => {
        s.practiceOk = plan.status === 'ready' && plan.problems.length === 0 && s.image ? { cardId, cardSize: drive.size, imageSha256: s.image.sha256 } : null
      })
      return plan
    })
    return result as FlashPlan | Fail
  })

  // Writes. Every check is made again here: the setting, the typed word, the practice run, and the card itself.
  // anyway: the battery question's "write anyway". acceptUnknown: the window's tick for "the chip is not known". Both are checked here.
  ipcMain.handle('move:write', async (event, driveId: unknown, cardId: unknown, typed: unknown, anyway: unknown, acceptUnknown: unknown, skipCheck: unknown) => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state?.image || typeof cardId !== 'string') return { status: 'blocked' as const, why: 'no-card' as const }
    if (!(await cardWritingAllowed())) return { status: 'blocked' as const, why: 'setting-off' as const }
    if (typed !== TYPED_WORD) return { status: 'blocked' as const, why: 'wrong-word' as const }
    // Just before the card is written, only the battery is asked again. It is a quick read, so it runs before the busy flag.
    if (anyway !== true && lookPower() === 'battery') return { status: 'blocked' as const, why: 'battery' as const }
    const system = chosenSystem(state)
    const set = await cardSet(host, practice)
    const drive = await set.one(cardId)
    if (!system || !drive || isOldCard(state, drive)) return { status: 'blocked' as const, why: 'no-card' as const }
    // The handheld's chip comes from the old card, never from the new one.
    const handheld = await handheldChipNow(host, state)
    if (handheld.chip === 'other') return { status: 'blocked' as const, why: 'other-chip' as const, found: handheld.found }
    if (handheld.chip === 'unknown' && acceptUnknown !== true) return { status: 'blocked' as const, why: 'unknown-chip' as const }
    const pass = state.practiceOk
    if (!pass || pass.cardId !== cardId || pass.imageSha256 !== state.image.sha256 || pass.cardSize !== drive.size) {
      return { status: 'blocked' as const, why: 'no-practice' as const }
    }
    // The hash result and the file's own identity. The file is read before the busy flag is taken.
    const gate = hashGate(state.image.sha256, state.hashCheck, state.uncheckedOk)
    if (!gate.ok) return { status: 'blocked' as const, why: gate.why }
    const now = await stat(state.image.path).catch(() => null)
    const again = now ? await hashFile(state.image.path).catch(() => null) : null
    const unchanged =
      now !== null &&
      again !== null &&
      again !== 'cancelled' &&
      sameFile({ size: state.image.size, mtimeMs: state.image.mtimeMs ?? Number.NaN, sha256: state.image.sha256 }, { size: now.size, mtimeMs: now.mtimeMs }, again.sha256)
    if (!unchanged) return { status: 'blocked' as const, why: 'image-changed' as const }
    if (!host.claimBusy()) return { status: 'blocked' as const, why: 'busy' as const }
    const blocker = powerSaveBlocker.start('prevent-app-suspension')
    try {
      assertNoFlash()
      const all = await set.all()
      const outcome: FlashOutcome = await startFlash(
        {
          ...requestFor(state, drive, system, await oldCardNow(host, state)),
          // skipCheck is the window's tick for "skip the check after writing". Only true skips; anything else checks.
          verify: skipCheck !== true,
          onProgress: (p: FlashProgress) => sendTo(event.sender, { kind: 'write', ...p })
        },
        await flashDeps(practice, helperPath, async () => all)
      )
      const after = outcome.status === 'done' ? ((await set.one(cardId)) ?? drive) : drive
      if (outcome.status === 'done') {
        // The written card's new mark is linked to its copies' folder, so the saves stay with it (see linkAfterWrite).
        const vault = practice ? null : host.vaultFor(drive)
        if (vault && after !== drive) await linkAfterWrite(vault, drive, after).catch(() => 'nothing' as const)
        await updateState(practice, (s) => {
          forgetNewCard(s)
          s.written = { card: refOf(after), imageSha256: s.image!.sha256, by: 'app' }
        })
      } else if (outcome.status === 'failed' && outcome.cardTouched) {
        // The card is no longer what an earlier write left on it.
        await updateState(practice, forgetNewCard)
      }
      await ledger(practice, host, after, {
        action: 'new-card',
        title: `Wrote ${system.name} to a new card`,
        items: [{ name: state.image.name }],
        result: outcome.status === 'done' ? (outcome.checked ? 'done' : 'not-checked') : 'failed',
        reason: outcome.status === 'done' && outcome.checked ? undefined : outcomeWords(outcome)
      })
      return { status: 'outcome' as const, outcome }
    } finally {
      powerSaveBlocker.stop(blocker)
      host.releaseBusy()
    }
  })

  ipcMain.handle('move:write-cancel', async (): Promise<boolean> => cancelFlash())

  // "Check this computer". Looks only: no busy flag, no change to the computer or the card.
  // Answers at once with what is known; the rest is "Looking…" until the window asks again. fresh starts a new run.
  ipcMain.handle('move:computer-check', async (_e, driveId: unknown, fresh: unknown): Promise<CheckResult | null> => {
    if (typeof driveId !== 'string') return null
    const existing = checkRuns.get(driveId)
    if (existing && fresh !== true) return existing.latest
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    const run: CheckRun = { latest: null as unknown as CheckResult, finished: false }
    checkRuns.set(driveId, run)
    void checkFor(host, state, practice, driveId, (r) => {
      run.latest = r
    }).then((r) => {
      run.latest = r
      run.finished = true
    })
    return run.latest
  })

  // A card written with Rufus. The app can't check the image, so this only checks the card has a start-up part.
  ipcMain.handle('move:rufus-card', async (_e, driveId: unknown, cardId: unknown): Promise<MoveView | Fail> => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state?.image || typeof cardId !== 'string') return fail('no-card')
    const drive = await (await cardSet(host, practice)).one(cardId)
    if (!drive || isOldCard(state, drive)) return fail('no-card')
    const boot = await findBootPartition(drive)
    if (!boot?.mountPath) return fail('no-start-part')
    const saved = await updateState(practice, (s) => {
      forgetNewCard(s)
      s.written = { card: refOf(drive), imageSha256: s.image!.sha256, by: 'rufus' }
    })
    return (await viewFor(saved, practice)) as MoveView
  })

  /* Step 5: the handheld */

  // The handheld folders on the new card, with the reason any is refused, the groups, and the one that matches the screen.
  ipcMain.handle('move:models', async (_e, driveId: unknown) => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state) return null
    const drive = await newCardNow(host, state)
    if (!drive) return { status: 'no-card' as const }
    const boot = await findBootPartition(drive)
    if (!boot?.mountPath) return { status: 'no-start-part' as const }
    const folders = await listModels(boot.mountPath, state.oldCard.screenKeys)
    const plans = await Promise.all(folders.map((f) => planModel(boot, f.folder).then((p) => p.refusal)))
    const oldCard = await oldCardNow(host, state)
    const groups = await describeDifferences(boot, folders, await oldCardDtb(oldCard))
    return {
      status: 'ok' as const,
      folders: folders.map((f, i) => ({ ...f, refusal: plans[i] ?? null, tried: state.tried.some((t) => t.folder === f.folder) })),
      picked: pickFolderOf(pickModel(folders, state.oldCard.board)),
      groups,
      applied: state.model?.folder ?? null
    }
  })

  ipcMain.handle('move:model-plan', async (_e, driveId: unknown, folder: unknown) => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    const drive = state ? await newCardNow(host, state) : null
    const boot = drive ? await findBootPartition(drive) : undefined
    if (!state || !boot?.mountPath || typeof folder !== 'string') return null
    if (!(await listModels(boot.mountPath, state.oldCard.screenKeys)).some((f) => f.folder === folder)) return null
    const plan = await planModel(boot, folder)
    return { folder: plan.folder, board: plan.board, group: plan.group, writes: plan.writes.map((w) => w.name), moveAside: plan.moveAside, bytes: plan.bytes, freeBytes: plan.freeBytes, refusal: plan.refusal }
  })

  // Applies one handheld folder. Earlier sets of files are kept by applyModel, so this can be run again for another folder.
  ipcMain.handle('move:model-apply', async (_e, driveId: unknown, folder: unknown): Promise<{ status: 'done'; copied: number; moved: string[] } | { status: 'failed'; reason: string; restored: boolean; problems: string[] } | Fail> => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state || typeof folder !== 'string') return fail('other')
    const drive = await newCardNow(host, state)
    if (drive && (await host.writeBlocked(drive))) return fail('card-file-list')
    const boot = drive ? await findBootPartition(drive) : undefined
    if (!drive || !boot?.mountPath) return fail('no-start-part')
    const known = await listModels(boot.mountPath, state.oldCard.screenKeys)
    const chosen = known.find((f) => f.folder === folder)
    if (!chosen) return fail('unknown-folder')
    // The card's top-level files are recorded before the change, so one Undo in History gives back the exact originals.
    const plan = await planModel(boot, folder)
    const snap = await snapshotModelFiles(drive, boot, [...new Set([...plan.moveAside, ...plan.writes.map((w) => w.name)])], `Chose the handheld folder ${folder}`)
    if (snap === null) return fail('other')
    const result = await run(() => applyModel(boot, folder))
    await finishModelFiles(snap, drive)
    if (isFail(result)) return result
    const outcome: ModelOutcome = result
    const board = chosen.board
    if (outcome.status === 'done') {
      await updateState(practice, (s) => {
        s.model = { folder, board }
        if (!s.tried.some((t) => t.folder === folder)) s.tried = [...s.tried, { folder, board }]
      })
    }
    await ledger(practice, host, drive, {
      action: 'settings',
      title: `Chose the handheld folder for ${board}`,
      items: [{ name: folder }],
      result: outcome.status === 'done' ? 'done' : 'failed',
      reason: outcome.status === 'done' ? undefined : 'The hardware files were not changed.'
    })
    if (outcome.status === 'done') return { status: 'done', copied: outcome.copied, moved: outcome.moved }
    return { status: 'failed', reason: outcome.reason, restored: outcome.restored, problems: outcome.problems }
  })

  // The start-up files backed up from the old card, for a new card with no folder for its board. Ids and listed names only.
  ipcMain.handle('move:backups', async (_e, driveId: unknown) => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    const drive = state ? await newCardNow(host, state) : null
    const vault = drive ? (practice ? (await getPractice()).vault : host.vaultFor(drive)) : null
    if (!vault) return { status: 'no-vault' as const, backups: [] }
    const backups = (await listBackups(vault)).map((b) => ({ name: b.name, created: b.created ?? null }))
    return { status: 'ok' as const, backups }
  })

  ipcMain.handle('move:backup-plan', async (_e, driveId: unknown, name: unknown): Promise<BootRestorePreview | Fail | null> => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    const drive = state ? await newCardNow(host, state) : null
    const vault = drive ? (practice ? (await getPractice()).vault : host.vaultFor(drive)) : null
    if (!drive || !vault || typeof name !== 'string' || /[\\/\0]/.test(name)) return null
    if (!(await listBackups(vault)).some((b) => b.name === name)) return null
    return planBootRestore(drive, vault, name)
  })

  ipcMain.handle('move:backup-apply', async (_e, driveId: unknown, planId: unknown, secondConfirm: unknown): Promise<BootRestoreOutcome | Fail | null> => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    const drive = state ? await newCardNow(host, state) : null
    if (drive && (await host.writeBlocked(drive))) return fail('card-file-list')
    if (!drive || typeof planId !== 'string' || typeof secondConfirm !== 'boolean') return fail('other')
    return run(() => applyBootRestore(drive, planId, { secondConfirm })) as Promise<BootRestoreOutcome | Fail>
  })

  /* Step 6: the first start */

  ipcMain.handle('move:started', async (_e, driveId: unknown, value: unknown): Promise<MoveView | null> => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state || typeof value !== 'boolean') return viewFor(state, practice)
    // "It started" only means something once a handheld folder has been applied (step 5). Before that it is refused.
    if (value && state.model === null) return viewFor(state, practice)
    if (practice && value) {
      const card = await newCardNow(host, state)
      if (card) await practiceFirstStart(card)
    }
    return viewFor(await updateState(practice, (s) => void (s.started = value)), practice)
  })

  // Ejecting the new card. The practice card is a folder, so it is never ejected.
  ipcMain.handle('move:eject-new', async (_e, driveId: unknown): Promise<EjectOutcome> => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state) return { status: 'failed' }
    if (practice) return { status: 'done' }
    const drive = await newCardNow(host, state)
    if (!drive) return { status: 'failed' }
    const result = await run(() => ejectDrive(drive))
    return isFail(result) ? { status: 'failed' } : result
  })

  /* Step 7: games and saves */

  ipcMain.handle('move:ready', async (_e, driveId: unknown): Promise<ReadyState | null> => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state) return null
    const drive = await newCardNow(host, state)
    if (!drive) return 'not-started-yet'
    return isReadyForGames(drive, state.oldCard.identity)
  })

  /** Where the games come from: the folder copied in step 1 when it is still there, else the old card. */
  async function bringSource(state: MoveState): Promise<BringSource | null> {
    if (state.copy.done && state.copy.folder && (await stat(state.copy.folder).then(() => true, () => false))) {
      return { kind: 'folder', folder: state.copy.folder }
    }
    const old = await oldCardNow(host, state)
    return old ? { kind: 'drive', drive: old } : null
  }

  // The games choice: every plugged-in card with its verdict (refused ones too, with the reason). Never a path.
  ipcMain.handle('move:games-cards', async (_e, driveId: unknown) => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state) return null
    const drives = await (await cardSet(host, practice)).all()
    const written = state.written?.card ?? null
    const cards = await Promise.all(
      drives.slice(0, MAX_CARDS).map(async (drive) => {
        const verdict = await gamesCardVerdict(drive, state.oldCard, written)
        return {
          id: drive.id,
          name: drive.name,
          size: drive.size,
          partitions: drive.partitions.map((p) => ({ label: p.label, filesystem: p.filesystem })),
          verdict: verdict.ok ? { ok: true as const, notes: verdict.notes } : { ok: false as const, text: verdict.text }
        }
      })
    )
    return { cards }
  })

  // Step 7's choice. 'same' is the new system card. 'separate' with a card id picks that card (checked here, again);
  // 'separate' without one opens the list. 'ask' clears the choice, and is refused while a copy runs or is done.
  ipcMain.handle('move:games-choice', async (_e, driveId: unknown, choice: unknown, cardId: unknown): Promise<MoveView | { status: 'refused'; text: string } | Fail | null> => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state) return null
    if (state.bring) return viewFor(state, practice)
    if (choice === 'same') {
      return viewFor(await updateState(practice, (s) => void (s.gamesCard = { choice: 'same' })), practice)
    }
    if (choice === 'ask') {
      if (!host.claimBusy()) return fail('busy')
      try {
        return viewFor(await updateState(practice, (s) => void (s.gamesCard = null)), practice)
      } finally {
        host.releaseBusy()
      }
    }
    if (choice !== 'separate') return viewFor(state, practice)
    if (cardId === undefined || cardId === null) {
      return viewFor(await updateState(practice, (s) => void (s.gamesCard = { choice: 'separate', card: null })), practice)
    }
    if (typeof cardId !== 'string') return fail('no-card')
    const drive = await (await cardSet(host, practice)).one(cardId)
    if (!drive) return { status: 'refused', text: 'That card is no longer plugged in. Look again.' }
    const verdict = await gamesCardVerdict(drive, state.oldCard, state.written?.card ?? null)
    if (!verdict.ok) return { status: 'refused', text: verdict.text }
    return viewFor(await updateState(practice, (s) => void (s.gamesCard = { choice: 'separate', card: gamesCardRef(drive) })), practice)
  })

  ipcMain.handle('move:bring-plan', async (_e, driveId: unknown) => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state) return null
    if (!state.gamesCard) return { status: 'not-chosen' as const }
    if (state.gamesCard.choice === 'separate') {
      if (!state.gamesCard.card) return { status: 'not-chosen' as const }
      const target = await gamesTargetNow(host, state)
      if (target.status === 'not-plugged') return { status: 'no-card' as const, target: 'games' as const }
      if (target.status === 'ambiguous') return { status: 'ambiguous' as const }
      if (target.status === 'refused') return { status: 'refused' as const, text: target.text }
      const source = await bringSource(state)
      if (!source) return { status: 'no-source' as const }
      const plan = await planBring(source, target.drive, gamesBringFor(state))
      return bringPlanView(source, plan, { name: target.drive.name, size: target.drive.size })
    }
    const drive = await newCardNow(host, state)
    if (!drive) return { status: 'no-card' as const, target: 'system' as const }
    const source = await bringSource(state)
    if (!source) return { status: 'no-source' as const }
    const plan = await planBring(source, drive)
    return bringPlanView(source, plan, null)
  })

  ipcMain.handle('move:bring-start', async (event, driveId: unknown): Promise<MoveView | Fail | { status: 'not-ready'; ready: ReadyState } | { status: 'blocked'; text: string }> => {
    const practice = isPractice(driveId)
    const state = await loadState(practice)
    if (!state) return fail('other')
    if (!state.gamesCard) return fail('other')
    const source = await bringSource(state)
    if (!source) return fail('no-source')
    let drive: Drive
    let games: GamesBring | undefined
    if (state.gamesCard.choice === 'separate') {
      const target = await gamesTargetNow(host, state)
      if (target.status !== 'ok') return { status: 'blocked', text: target.status === 'refused' ? target.text : 'The games card is not plugged in, or more than one card could be it. Nothing was copied.' }
      drive = target.drive
      games = gamesBringFor(state)
    } else {
      const system = await newCardNow(host, state)
      if (!system) return fail('no-source')
      const ready = await isReadyForGames(system, state.oldCard.identity)
      if (ready !== 'ready') return { status: 'not-ready', ready }
      drive = system
    }
    const result = await run(async () => {
      const controller = new AbortController()
      currentAbort = controller
      if (await host.writeBlocked(drive)) return fail('card-file-list')
      const outcome = await bringOver(source, drive, {
        signal: controller.signal,
        games,
        onProgress: (p: CopyProgress) => sendTo(event.sender, { kind: 'bring', ...p })
      })
      if (outcome.status === 'done') {
        await updateState(practice, (s) => void (s.bring = { copied: outcome.copied, skipped: outcome.skipped, bytes: outcome.bytes, problems: outcome.problems.slice(0, 50) }))
      }
      await ledger(practice, host, drive, {
        action: 'copy',
        title: games ? 'Copied games and saves to the games card' : 'Copied games and saves to the new card',
        items: [],
        result: outcome.status === 'done' ? (outcome.problems.length ? 'partly' : 'done') : 'failed',
        reason: outcome.status === 'done' ? undefined : 'Some files were not copied. Running the copy again carries on.'
      })
      return outcome
    })
    if (isFail(result)) return result
    return viewFor(await loadState(practice), practice) as Promise<MoveView>
  })

  registerDownloadHandlers({
    recordImage: async (driveId, check, original) => {
      const practice = isPractice(driveId)
      const saved = await recordCheckedImage(practice, check, original)
      return saved.view
    },
    isPractice: (driveId) => isPractice(driveId),
    downloadsRoot: () => join(workFolder(), 'system-downloads')
  })

  return { cleanup: cleanupMovePractice }
}

/** Sends progress for the current job to the window that asked for it. */
function sendTo(sender: WebContents, payload: unknown): void {
  if (!sender.isDestroyed()) sender.send(PROGRESS, payload)
}

/** The folder a pick names, or null when the person must choose from the list. */
function pickFolderOf(pick: ReturnType<typeof pickModel>): string | null {
  return pick.status === 'picked' ? pick.folder : null
}
