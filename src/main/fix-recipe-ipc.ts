import { BLOCKED_ACTION_TEXT } from '../core/write-gate'
import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent, type OpenDialogOptions, type SaveDialogOptions } from 'electron'
import { randomUUID } from 'node:crypto'
import { stat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { lookAtGame, suggestEmulator, tryEmulator, tryRecipePatch } from '../core/fix-card'
import { checkRecipeForSave, readRecipe, WHY_CHOICES, type FixRecipe, type RecipeContext, type WhyChoice } from '../core/fix-recipe'
import { identifySystem } from '../core/identify'
import { SYSTEMS } from '../core/systems'
import { emulatorChoices, locate } from '../core/game-check'
import { isOnCard, writeExportFile } from '../core/library-export'
import { checkDrive } from '../core/safety'
import type { Drive } from '../core/types'
import type { Busy } from '../preload/handheld-api'
import { recordEntry, cardName } from './record'
import rawPatches from '../../data/patches.json'
import { readPatchList, type PatchEntry } from '../core/patches-list'
import { matchFixesForFile } from '../core/patches-match'
import rawGameFixes from '../../data/game-fixes.json'
import { checkGameFixes, matchKnownFixes, viewOf, type FixCheck } from '../core/game-fixes'
import { hashGameFile } from '../core/game-file-hash'
import { gamesPartitions } from '../core/scan'

const KNOWN_FIXES = readPatchList(JSON.stringify(rawPatches)).entries
/** The shared list of known fixes (#301), checked once. A list that fails its check is shown as unreadable, never as empty. */
const GAME_FIXES: FixCheck = checkGameFixes(rawGameFixes, (console, emulator, core) =>
  emulatorChoices(console).some((c) => c.emulator === emulator && c.core === core)
)

/** The words the panel shows for one known fix. No file names, paths or checksums. */
function fixView(e: PatchEntry) {
  return { id: e.id, title: e.title, seen: e.seen, check: e.check, undo: e.undo, readOnly: e.state === 'idea' }
}

/*
 * The window's side of a fix recipe. The window sends ids and typed words only. Recipe files are picked here,
 * read here and kept here: the window never sees a computer path or a file checksum. Every change goes through
 * the existing change engine, so Undo works after a restart.
 */

export interface RecipeIpcDeps {
  findDrive(id: unknown): Promise<Drive | null>
  writeBlocked(drive: Drive): Promise<boolean>
  vaultFor(drive: Drive): string | null
  /** Runs a write under the shared busy flag. Reads don't use it. */
  run<R>(task: () => Promise<R>): Promise<R | Busy | { status: 'failed'; reason: 'other' }>
  titleOf(gameId: string): string
  consoleOf(gameId: string): { folder: string; name: string }
}

const MAX_OPEN_BYTES = 64 * 1024
const WINDOW_LOOK_KEYS = ['status', 'reason', 'size', 'biosMissing', 'archiveDamaged', 'notes'] as const

/** Recipes opened and checked, kept until the app closes. Only the id goes to the window. */
const opened = new Map<string, { gameId: string; recipe: FixRecipe }>()
/** Exact texts waiting for a Save click. The window gets the text to show, then only the id back. */
const pending = new Map<string, { gameId: string; text: string }>()

/** The handheld's systems from data/systems.json, then ArkOS and "other". Each name appears once. */
export function systemOptions(): string[] {
  return [...new Set([...SYSTEMS.map((s) => s.name), 'ArkOS', 'other'])]
}

function contextFor(gameId: string, deps: RecipeIpcDeps): RecipeContext | null {
  const folder = deps.consoleOf(gameId).folder
  if (!folder) return null
  return { console: folder, emulatorChoices: emulatorChoices(folder), systems: systemOptions() }
}

/*
 * The shared known-fixes list (#301) for this exact file. The file is hashed here; the window gets the entries'
 * words and, for the "give a fix back" text only, the file's size and checksums. Never a path or a file name.
 */
async function knownFixLook(drive: Drive, gameId: string, deps: RecipeIpcDeps, size: number) {
  if (!GAME_FIXES.ok) return { status: 'list-unreadable' as const, reason: "The list of known fixes couldn't be read, so none is shown. Nothing is decided from that." }
  const located = locate(gamesPartitions(drive), gameId)
  const folder = deps.consoleOf(gameId).folder
  if (!located || !folder) return { status: 'unreadable' as const, reason: "This game's file couldn't be matched to the list, so nothing is decided from that." }
  const hashes = await hashGameFile(join(located.root, located.localId), folder, size).catch(() => null)
  if (!hashes) return { status: 'unreadable' as const, reason: "The game file couldn't be read for the list, so nothing is decided from that." }
  const match = matchKnownFixes(GAME_FIXES.entries, { console: folder, title: deps.titleOf(gameId), full: hashes.full, skipped: hashes.skipped })
  return {
    status: 'checked' as const,
    exact: match.exact.map(viewOf),
    otherVersion: match.otherVersion.length > 0,
    report: { console: folder, system: deps.consoleOf(gameId).name, size: hashes.full.size, sha1: hashes.full.sha1, crc32: hashes.full.crc32 }
  }
}

export function registerRecipeIpc(deps: RecipeIpcDeps): void {
  /** The lists the panel shows for one game: handheld systems (with the one this card seems to be), emulators. */
  ipcMain.handle('recipe:options', async (_event: IpcMainInvokeEvent, id: unknown, gameId: unknown) => {
    if (typeof gameId !== 'string' || gameId.length > 1000) throw new Error('Invalid game')
    const drive = await deps.findDrive(id)
    const folder = deps.consoleOf(gameId).folder
    let preselect: string | null = null
    if (drive) {
      const hasBootIni = (await Promise.all(drive.partitions.map((p) => (p.mountPath ? stat(join(p.mountPath, 'boot.ini')).then(() => true, () => false) : false)))).some(Boolean)
      if (identifySystem(drive.partitions, hasBootIni).family === 'arkos-family') preselect = 'ArkOS'
    }
    // The suggestion is a starting value with its reason. Every try is checked again when it is applied.
    const suggestion = drive && folder ? await suggestEmulator(drive, gameId).catch(() => null) : null
    return {
      systems: systemOptions(),
      preselect,
      suggestion: suggestion && suggestion.kind === 'filled' ? { ...suggestion, label: `${suggestion.value.emulator}${suggestion.value.core ? ` (${suggestion.value.core})` : ''}` } : suggestion,
      emulators: folder ? emulatorChoices(folder).map((c) => ({ emulator: c.emulator, core: c.core, label: `${c.emulator}${c.core ? ` (${c.core})` : ''}` })) : []
    }
  })

  /** Tries one emulator for this game. Works for a game the checker offers nothing for. Undo is kept in the card's record. */
  ipcMain.handle('recipe:try-emulator', (_event: IpcMainInvokeEvent, id: unknown, gameId: unknown, emulator: unknown, core: unknown) => {
    if (typeof gameId !== 'string' || typeof emulator !== 'string' || (core !== null && typeof core !== 'string')) throw new Error('Invalid emulator')
    return deps.run(async () => {
      const drive = await deps.findDrive(id)
      if (!drive) return { status: 'failed', reason: 'The card has gone.' }
      const out = await tryEmulator(drive, gameId, emulator, core)
      if (out.status === 'done' && out.undoId) {
        await recordEntry(drive, deps.vaultFor(drive), 'repair', `Use ${emulator}: ${deps.titleOf(gameId)}`, 'done', [
          { name: cardName(gameId), console: deps.consoleOf(gameId).name }
        ], { undo: out.undoId })
        return { status: 'done', undoId: out.undoId }
      }
      if (out.status === 'refused') return { status: 'failed', reason: out.reason }
      if (out.status === 'changed') return { status: 'failed', reason: 'This emulator is not one the app lists for this game, so nothing was changed.' }
      return { status: 'failed', reason: 'The emulator could not be set, so nothing was changed.' }
    })
  })

  ipcMain.handle('recipe:look', async (_event: IpcMainInvokeEvent, id: unknown, gameId: unknown) => {
    if (typeof gameId !== 'string' || gameId.length > 1000) throw new Error('Invalid game')
    const drive = await deps.findDrive(id)
    if (!drive) return { status: 'unreadable', reason: 'The card has gone.' }
    const result = await lookAtGame(drive, gameId)
    const out: Record<string, unknown> = {}
    for (const key of WINDOW_LOOK_KEYS) if (key in result) out[key] = (result as unknown as Record<string, unknown>)[key]
    // Known fixes for this exact file: matched by name, size and checksum only (#350 step 4).
    if (result.status === 'read') {
      const name = gameId.slice(gameId.lastIndexOf('/') + 1)
      const matched = matchFixesForFile(KNOWN_FIXES, { name, bytes: result.size, sha256: result.sha256 })
      out.fixes = { offer: matched.offer.map(fixView), readOnly: matched.readOnly.map(fixView) }
      out.knownFix = await knownFixLook(drive, gameId, deps, result.size)
    }
    return out
  })

  ipcMain.handle('recipe:open', async (event: IpcMainInvokeEvent, id: unknown, gameId: unknown) => {
    if (typeof gameId !== 'string' || gameId.length > 1000) throw new Error('Invalid game')
    const drive = await deps.findDrive(id)
    if (!drive) return { status: 'failed', reason: 'The card has gone.' }
    const ctx = contextFor(gameId, deps)
    if (!ctx) return { status: 'failed', reason: 'This game is not a console the app knows.' }
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options: OpenDialogOptions = { properties: ['openFile'], filters: [{ name: 'Fix recipe', extensions: ['json'] }] }
    const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
    const path = picked.filePaths[0]
    if (picked.canceled || !path) return { status: 'cancelled' }
    const info = await stat(path).catch(() => null)
    if (!info || !info.isFile()) return { status: 'failed', reason: 'The file could not be read.' }
    if (info.size > MAX_OPEN_BYTES) return { status: 'failed', reason: 'This file is too large to be a fix.' }
    const text = await readFile(path, 'utf8').catch(() => null)
    if (text === null) return { status: 'failed', reason: 'The file could not be read.' }
    const read = readRecipe(text, ctx)
    if (!read.ok) return { status: 'failed', reason: read.reason }
    const look = await lookAtGame(drive, gameId)
    if (look.status !== 'read') return { status: 'failed', reason: look.reason }
    if (look.sha256 !== read.value.file.sha256 || look.size !== read.value.file.size) {
      return { status: 'failed', reason: 'This fix is for a different file. It does not match this game, so nothing was done.' }
    }
    const token = randomUUID()
    opened.set(token, { gameId, recipe: read.value })
    const r = read.value
    return {
      status: 'ok',
      token,
      title: r.title,
      system: r.system,
      why: r.why,
      brokeAt: r.brokeAt,
      emulatorVersion: r.emulatorVersion,
      kind: r.change.type,
      changedBytes: r.change.type === 'patch' ? r.change.pieces.reduce((n, p) => n + p.hex.length / 2, 0) : null
    }
  })

  ipcMain.handle('recipe:try-patch', (_event: IpcMainInvokeEvent, id: unknown, gameId: unknown, token: unknown) => {
    if (typeof gameId !== 'string' || typeof token !== 'string') throw new Error('Invalid fix')
    const entry = opened.get(token)
    if (!entry || entry.gameId !== gameId) return { status: 'failed', reason: 'Open the fix again.' }
    return deps.run(async () => {
      const drive = await deps.findDrive(id)
      if (drive && (await deps.writeBlocked(drive))) return { status: 'failed', reason: BLOCKED_ACTION_TEXT }
      if (!drive || !checkDrive(drive).ok) return { status: 'failed', reason: 'The card has gone.' }
      const out = await tryRecipePatch(drive, gameId, entry.recipe)
      if (out.status === 'done') {
        await recordEntry(drive, deps.vaultFor(drive), 'repair', `Copy with a fix: ${deps.titleOf(gameId)}`, 'done', [
          { name: cardName(gameId), console: deps.consoleOf(gameId).name }
        ], { undo: out.changeId })
        return { status: 'done', undoId: out.changeId, name: out.name }
      }
      if (out.status === 'interrupted') return { status: 'interrupted', undoId: out.changeId, reason: out.reason }
      return { status: 'failed', reason: out.reason }
    })
  })

  /** "Did it get past that spot?" Yes or No is kept in the card's record. "Not tried yet" is kept on screen only. */
  ipcMain.handle('recipe:answer', async (_event: IpcMainInvokeEvent, id: unknown, gameId: unknown, answer: unknown) => {
    if (typeof gameId !== 'string' || (answer !== 'yes' && answer !== 'no' && answer !== 'not-tried')) throw new Error('Invalid answer')
    if (answer === 'not-tried') return { status: 'ok' }
    const drive = await deps.findDrive(id)
    if (!drive) return { status: 'failed', reason: 'The card has gone.' }
    await recordEntry(drive, deps.vaultFor(drive), 'repair', `Got past the spot: ${answer === 'yes' ? 'yes' : 'no'}, ${deps.titleOf(gameId)}`, answer === 'yes' ? 'done' : 'failed', [
      { name: cardName(gameId), console: deps.consoleOf(gameId).name }
    ])
    return { status: 'ok' }
  })

  /**
   * Builds the fix from what the person chose, and returns its exact text. Nothing is written here. The text is the
   * same text Save writes. `source` is the emulator fix the checker offers (by fix id) or an opened recipe (by token).
   */
  ipcMain.handle(
    'recipe:preview-save',
    async (
      _event: IpcMainInvokeEvent,
      id: unknown,
      gameId: unknown,
      input: unknown
    ): Promise<{ status: 'ok'; token: string; text: string } | { status: 'failed'; reason: string }> => {
      if (typeof gameId !== 'string' || typeof input !== 'object' || input === null) throw new Error('Invalid fix')
      const typed = input as { why?: unknown; brokeAt?: unknown; system?: unknown; emulatorVersion?: unknown; emulator?: unknown; token?: unknown }
      const drive = await deps.findDrive(id)
      if (!drive) return { status: 'failed', reason: 'The card has gone.' }
      const ctx = contextFor(gameId, deps)
      if (!ctx) return { status: 'failed', reason: 'This game is not a console the app knows.' }
      const look = await lookAtGame(drive, gameId)
      if (look.status !== 'read') return { status: 'failed', reason: look.reason }

      let change: FixRecipe['change'] | null = null
      if (typeof typed.token === 'string') {
        const entry = opened.get(typed.token)
        if (entry && entry.gameId === gameId) change = entry.recipe.change
      } else if (typed.emulator && typeof typed.emulator === 'object') {
        // The emulator the person just tried and says got past the spot. readRecipe checks it is on the app's list.
        const e = typed.emulator as { emulator?: unknown; core?: unknown }
        if (typeof e.emulator === 'string' && (e.core === null || typeof e.core === 'string')) change = { type: 'emulator', emulator: e.emulator, core: e.core }
      }
      if (!change) return { status: 'failed', reason: 'Choose the fix that got past the spot first.' }

      const why = typeof typed.why === 'string' && (WHY_CHOICES as readonly string[]).includes(typed.why) ? (typed.why as WhyChoice) : null
      if (why === null) return { status: 'failed', reason: 'Choose a reason from the list.' }
      if (typeof typed.system !== 'string' || (typed.system !== 'other' && !systemOptions().includes(typed.system))) {
        return { status: 'failed', reason: 'Choose a system from the list.' }
      }
      if (typeof typed.brokeAt !== 'string' || typeof typed.emulatorVersion !== 'string') return { status: 'failed', reason: 'Fill in the words first.' }

      const recipe: FixRecipe = {
        format: 'rk3326-fix-recipe',
        version: 1,
        console: ctx.console,
        title: deps.titleOf(gameId),
        system: typed.system,
        file: { size: look.size, sha256: look.sha256 },
        brokeAt: typed.brokeAt,
        why,
        emulatorVersion: typed.emulatorVersion,
        change,
        confirmed: true
      }
      const saved = checkRecipeForSave(recipe, ctx)
      if (!saved.ok) return { status: 'failed', reason: saved.reason }
      const token = randomUUID()
      pending.set(token, { gameId, text: saved.value })
      return { status: 'ok', token, text: saved.value }
    }
  )

  ipcMain.handle('recipe:save', async (event: IpcMainInvokeEvent, id: unknown, token: unknown) => {
    if (typeof token !== 'string') throw new Error('Invalid save')
    const entry = pending.get(token)
    if (!entry) return { status: 'failed', reason: 'Show the text again before saving.' }
    const drive = await deps.findDrive(id)
    if (!drive) return { status: 'failed', reason: 'The card has gone.' }
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options: SaveDialogOptions = { defaultPath: 'fix-recipe.json', filters: [{ name: 'Fix recipe', extensions: ['json'] }] }
    const picked = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
    if (picked.canceled || !picked.filePath) return { status: 'cancelled' }
    if (isOnCard(picked.filePath, drive)) return { status: 'failed', reason: 'Save the file on this computer, not on the card.' }
    try {
      await writeExportFile(picked.filePath, Buffer.from(entry.text, 'utf8'))
    } catch {
      return { status: 'failed', reason: 'The file could not be written.' }
    }
    pending.delete(token)
    return { status: 'saved' }
  })
}
