import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { applyStreamedFiles, undoChange, type StreamedFile } from './changes'
import { applyGameFix } from './game-fix'
import { inspectGame, locate } from './game-check'
import { compareReads, applyPatchPieces, type FixRecipe } from './fix-recipe'
import type { GameFixOutcome } from './handheld-types'
import { MAX_OUTPUT_BYTES } from './patch'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { Drive } from './types'

/*
 * The card side of a fix recipe: look at a game, try an emulator the checker offers for it, or try a recipe's
 * patch as a new copy beside the game. Every write goes through changes.ts so Undo works, including after the
 * app is closed and opened. Paths stay in this file: the window only gets ids and words.
 */

export type LookResult =
  | { status: 'unreadable'; reason: string }
  | { status: 'differs'; reason: string }
  | {
      status: 'read'
      size: number
      sha256: string
      /** From the existing checker: a BIOS file this game needs is missing. */
      biosMissing: boolean
      /** From the existing checker: the archive (zip or 7z) is damaged. Inside entries are checked in deep mode. */
      archiveDamaged: boolean
      /** The file type the checker found, in its own words, for the person to read. */
      notes: string[]
    }

async function hashFile(path: string): Promise<{ size: number; sha256: string }> {
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer)
    size += (chunk as Buffer).length
  }
  return { size, sha256: hash.digest('hex') }
}

/** Reads the game file twice and compares. Refuses to say "fine" when the two reads disagree. */
export async function lookAtGame(drive: Drive, gameId: string, readOnce: (path: string) => Promise<{ size: number; sha256: string }> = hashFile): Promise<LookResult> {
  if (!checkDrive(drive).ok) return { status: 'unreadable', reason: "The card can't be read right now." }
  const located = locate(gamesPartitions(drive), gameId)
  if (!located) return { status: 'unreadable', reason: 'This game was not found on the card.' }
  const path = join(located.root, located.localId)
  const first = await readOnce(path).catch(() => null)
  const second = await readOnce(path).catch(() => null)
  if (!first || !second) return { status: 'unreadable', reason: "The game file couldn't be read. Nothing is decided from that." }
  if (compareReads(first, second) === 'differs') {
    return {
      status: 'differs',
      reason:
        'This file reads differently each time. The card may be failing, so this is not a game problem. Use the card health tool, and do not try a fix yet.'
    }
  }
  const now = await inspectGame(drive, gameId).catch(() => null)
  if (!now) return { status: 'unreadable', reason: "The game's details couldn't be checked, so nothing is decided." }
  const kinds = now.problem?.kinds ?? []
  const notes: string[] = []
  if (kinds.includes('missing-bios')) notes.push('A BIOS file this game needs is missing.')
  if (kinds.includes('damaged-archive')) notes.push('The archive looks damaged.')
  return {
    status: 'read',
    size: first.size,
    sha256: first.sha256,
    biosMissing: kinds.includes('missing-bios'),
    archiveDamaged: kinds.includes('damaged-archive'),
    notes
  }
}

/**
 * Tries one emulator for this game only, through the fix the checker already offers (#175). Only an emulator the
 * checker offers for this game is used, so a recipe can't pick anything else.
 */
export async function tryEmulator(drive: Drive, gameId: string, emulator: string, core: string | null): Promise<GameFixOutcome> {
  const now = await inspectGame(drive, gameId).catch(() => null)
  if (!now) return { status: 'failed', reason: 'other' }
  const proposal = now.proposals.find((p) => p.payload.type === 'switch' && p.payload.emulator === emulator && p.payload.core === core)
  if (!proposal) return { status: 'changed' }
  return applyGameFix(drive, gameId, proposal.fix)
}

export interface PatchPlan {
  /** The new file's name, beside the game. Made from the game's name. */
  name: string
  /** Its place inside the games partition, "/" between folders. */
  rel: string
  bytes: number
  changedBytes: number
  pieces: number
  out: Buffer
}

/** The new file's name: the game's name with " (fixed)" before the extension. */
export function fixedName(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  if (dot <= 0) return `${fileName} (fixed)`
  return `${fileName.slice(0, dot)} (fixed)${fileName.slice(dot)}`
}

/**
 * Works out the patched copy without writing anything. Refuses unless the game file is exactly the recipe's file,
 * the result has the recipe's checksum, and no file with the new name exists yet.
 */
export async function planRecipePatch(drive: Drive, gameId: string, recipe: FixRecipe): Promise<{ ok: true; plan: PatchPlan } | { ok: false; reason: string }> {
  if (!checkDrive(drive).ok) return { ok: false, reason: "The card can't be used right now." }
  if (recipe.change.type !== 'patch') return { ok: false, reason: 'This fix is not a patch.' }
  const located = locate(gamesPartitions(drive), gameId)
  if (!located) return { ok: false, reason: 'This game was not found on the card.' }
  const path = join(located.root, located.localId)
  const source = await readFile(path).catch(() => null)
  if (!source) return { ok: false, reason: "The game file couldn't be read, so nothing was changed." }
  if (source.length > MAX_OUTPUT_BYTES) return { ok: false, reason: 'This game file is too large for this fix.' }
  const applied = applyPatchPieces(source, recipe.file, recipe.change)
  if (!applied.ok) return applied

  const slash = located.localId.lastIndexOf('/')
  const parent = located.localId.slice(0, slash + 1)
  const fileName = located.localId.slice(slash + 1)
  const name = fixedName(fileName)
  const names = await readdir(join(located.root, parent)).catch(() => null)
  if (!names) return { ok: false, reason: "The game's folder couldn't be read, so nothing was changed." }
  if (names.some((n) => n.toLowerCase() === name.toLowerCase())) {
    return { ok: false, reason: 'A file with the new name is already here, so nothing was changed.' }
  }
  const changedBytes = recipe.change.pieces.reduce((sum, p) => sum + p.hex.length / 2, 0)
  return {
    ok: true,
    plan: { name, rel: `${parent}${name}`, bytes: applied.value.length, changedBytes, pieces: recipe.change.pieces.length, out: applied.value }
  }
}

export type PatchTryOutcome = { status: 'done'; changeId: string; name: string } | { status: 'failed'; reason: string }

/**
 * Writes the patched copy beside the game as one change, then checks the copy and the original by SHA-256. If the
 * copy is wrong, the change is undone before anything is reported. The original is never written.
 */
export async function tryRecipePatch(drive: Drive, gameId: string, recipe: FixRecipe, signal?: AbortSignal): Promise<PatchTryOutcome> {
  const change = recipe.change
  if (change.type !== 'patch') return { status: 'failed', reason: 'This fix is not a patch.' }
  const planned = await planRecipePatch(drive, gameId, recipe)
  if (!planned.ok) return { status: 'failed', reason: planned.reason }
  const { plan } = planned
  const file: StreamedFile = {
    path: plan.rel,
    bytes: plan.out.length,
    crc32: crc32(plan.out) >>> 0,
    open: async () => chunksOf(plan.out)
  }
  const outcome = await applyStreamedFiles(drive, [file], `Patch copy: ${plan.name}`, () => {}, signal)
  if (outcome.status !== 'done') return { status: 'failed', reason: 'The copy could not be saved, so nothing was left behind.' }

  const located = locate(gamesPartitions(drive), gameId)
  const copyOk = located !== null && (await hashFile(join(located.root, plan.rel)).catch(() => null))?.sha256 === change.afterSha256
  const originalOk = located !== null && (await hashFile(join(located.root, located.localId)).catch(() => null))?.sha256 === recipe.file.sha256
  if (!copyOk || !originalOk) {
    await undoChange(drive, outcome.changeId)
    return { status: 'failed', reason: 'The copy did not check out, so it was taken back. The original was not changed.' }
  }
  return { status: 'done', changeId: outcome.changeId, name: plan.name }
}

async function* chunksOf(bytes: Buffer): AsyncGenerator<Uint8Array> {
  const size = 1024 * 1024
  for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, Math.min(bytes.length, at + size))
}
