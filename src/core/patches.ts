/*
 * Apply a patch to a game on the card and save the result as a NEW file beside it.
 *
 * Reading never changes anything. The new file is written by changes.ts (applyStreamedFiles), so History has one
 * Undo that removes exactly that copy. The original game is never touched. Everything that can fail is checked
 * before the first byte is written, and the write itself happens only inside context.change().
 */
import { createHash } from 'node:crypto'
import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, parse } from 'node:path'
import { crc32 } from 'node:zlib'
import { freeBytesOf } from './archives'
import { type StreamedFile } from './changes'
import { applyPatch, describePatch, MAX_OUTPUT_BYTES, PatchError, type PatchInfo } from './patch'
import { stemRefusal } from './rename-plan'
import { gamesPartitions } from './scan'
import type { Drive } from './types'

/** Free space kept spare after the copy is written, so the card is not filled to the last byte. */
const SPARE_BYTES = 64 * 1024 * 1024
/** Bytes handed to changes.ts at a time. */
const CHUNK_BYTES = 1024 * 1024
/** Archives are refused by name and by their first bytes. */
const ARCHIVE_NAMES = /\.(zip|7z|rar|gz|tgz|tar|xz|bz2)$/i
const ARCHIVE_STARTS = [Buffer.from('PK\x03\x04', 'latin1'), Buffer.from('7z\xbc\xaf\x27\x1c', 'latin1'), Buffer.from('Rar!', 'latin1'), Buffer.from([0x1f, 0x8b])]

/** What the window is shown about a checked pair of files. Names and sizes only, never paths. */
export interface PatchPreview {
  /** The game's file name on the card. */
  game: string
  gameSize: number
  patch: string
  format: string
  checkNote: string
  outputSize: number
  /** Suggested name for the copy, without the extension: "<game name> (patched)". */
  suggestedName: string
  /** The game's extension, with its dot, or "" when it has none. The copy keeps it. */
  extension: string
}

/** A pair of files that has been checked. The paths stay in the main process. */
export interface PreparedPatch {
  gamePath: string
  patchPath: string
  gameSha: string
  patchSha: string
  info: PatchInfo
  preview: PatchPreview
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Reads one input file. Refuses links, archives and anything bigger than maxBytes, before the file is read in full. */
async function readInput(path: string, label: 'game' | 'patch', maxBytes: number): Promise<Buffer> {
  if (!isAbsolute(path)) throw new PatchError('failed', `The ${label} file can't be found.`)
  const info = await lstat(path).catch(() => null)
  if (!info) throw new PatchError('failed', `The ${label} file can't be found.`)
  if (info.isSymbolicLink()) throw new PatchError('failed', `The ${label} is a link, so it can't be used. Choose the file itself.`)
  if (!info.isFile()) throw new PatchError('failed', `The ${label} isn't a file.`)
  if (info.size > maxBytes) {
    throw new PatchError('too-big', `The ${label} is bigger than 256 MB, so it can't be patched here.`)
  }
  const bytes = await readFile(path).catch(() => null)
  if (!bytes) throw new PatchError('failed', `The ${label} file couldn't be read.`)
  if (bytes.length > maxBytes) throw new PatchError('too-big', `The ${label} is bigger than 256 MB, so it can't be patched here.`)
  if (looksArchived(basename(path), bytes)) {
    throw new PatchError(
      'unsupported',
      label === 'game'
        ? 'This game is zipped. Unpack it first with the Unpack zipped games tool, then choose the game again.'
        : 'This patch is zipped. Unzip it first, then choose the patch file again.'
    )
  }
  return bytes
}

function looksArchived(name: string, bytes: Buffer): boolean {
  if (ARCHIVE_NAMES.test(name)) return true
  return ARCHIVE_STARTS.some((start) => bytes.length >= start.length && bytes.subarray(0, start.length).equals(start))
}

/**
 * Checks a game and a patch and works out what the copy will be. Reads both files and builds the copy in memory
 * to prove it can be made, then throws it away. Writes nothing. Throws PatchError with a plain sentence.
 */
export async function preparePatch(gamePath: string, patchPath: string, maxBytes = MAX_OUTPUT_BYTES): Promise<PreparedPatch> {
  const game = await readInput(gamePath, 'game', maxBytes)
  const patch = await readInput(patchPath, 'patch', maxBytes)
  const [gameReal, patchReal] = await Promise.all([realpath(gamePath), realpath(patchPath)])
  if (gameReal === patchReal) throw new PatchError('failed', 'The game and the patch are the same file.')

  const info = describePatch(patch, maxBytes)
  // Throws when the game is the wrong version or the result has the wrong checksum. The result itself is not kept.
  const outputSize = applyPatch(game, patch, maxBytes).length
  const name = basename(gamePath)
  const { name: stem, ext } = parse(name)
  return {
    gamePath,
    patchPath,
    gameSha: sha256(game),
    patchSha: sha256(patch),
    info,
    preview: {
      game: name,
      gameSize: game.length,
      patch: basename(patchPath),
      format: info.label,
      checkNote: info.checkNote,
      outputSize,
      suggestedName: `${stem} (patched)`,
      extension: ext
    }
  }
}

/**
 * The name for the copy, without its extension. `typed` is what the person typed, or undefined for the suggested
 * name. The game's own extension is taken off if it was typed, then the name rules from rename-plan.ts are applied.
 */
export function copyStem(gameFileName: string, typed: unknown, suggested: string): { ok: true; stem: string } | { ok: false; reason: string } {
  if (typed === undefined) return { ok: true, stem: suggested }
  if (typeof typed !== 'string') return { ok: false, reason: 'Type a name for the copy.' }
  let stem = typed.trim()
  const ext = parse(gameFileName).ext
  if (ext && stem.toLowerCase().endsWith(ext.toLowerCase())) stem = stem.slice(0, stem.length - ext.length)
  const reason = stemRefusal(stem)
  return reason ? { ok: false, reason } : { ok: true, stem }
}

/** A checked copy, ready to be written by changes.ts. Names and sizes only for the window. */
export interface CardCopy {
  file: StreamedFile
  /** The new file's name, with its extension. */
  name: string
  /** Its place on the card, from the games partition, with "/" between folders. */
  rel: string
}

/**
 * Checks everything needed to write the copy on the card, and reads the game and patch again so a change since
 * the check is caught. Writes nothing. `freeBytes` can be given by tests; by default the card's free space is measured.
 */
export async function planCardCopy(
  drive: Drive,
  prepared: PreparedPatch,
  gameRel: string,
  stem: string,
  options: { maxBytes?: number; freeBytes?: (root: string) => Promise<number | null> } = {}
): Promise<CardCopy> {
  const maxBytes = options.maxBytes ?? MAX_OUTPUT_BYTES
  const partitions = gamesPartitions(drive)
  const root = partitions.length === 1 ? partitions[0]!.mountPath : null
  if (!root) throw new PatchError('failed', "The card's games folder couldn't be found, so nothing was saved.")

  const name = `${stem}${prepared.preview.extension}`
  const slash = gameRel.lastIndexOf('/')
  const rel = `${gameRel.slice(0, slash + 1)}${name}`

  const game = await readInput(prepared.gamePath, 'game', maxBytes).catch(() => null)
  const patch = await readInput(prepared.patchPath, 'patch', maxBytes).catch(() => null)
  if (!game || !patch || sha256(game) !== prepared.gameSha || sha256(patch) !== prepared.patchSha) {
    throw new PatchError('failed', 'The game or the patch changed after it was checked. Choose them again.')
  }
  const out = applyPatch(game, patch, maxBytes)

  const folder = dirname(prepared.gamePath)
  const names = await readdir(folder).catch(() => null)
  if (!names) throw new PatchError('failed', "The game's folder couldn't be read, so nothing was saved.")
  const lower = name.toLowerCase()
  if (names.some((n) => n.toLowerCase() === lower)) {
    throw new PatchError('failed', 'A file with that name is already on the card, so nothing was saved. Choose another name.')
  }

  const free = await (options.freeBytes ?? freeBytesOf)(root)
  const need = out.length + SPARE_BYTES
  if (free === null || free < need) {
    throw new PatchError(
      'failed',
      `The copy needs ${formatBytes(need)} free on the card, but the card has ${free === null ? 'no reading' : formatBytes(free)}. Nothing was saved.`
    )
  }

  const file: StreamedFile = {
    path: rel,
    bytes: out.length,
    crc32: crc32(out) >>> 0,
    open: async () => chunksOf(out)
  }
  return { file, name, rel }
}

async function* chunksOf(bytes: Buffer): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < bytes.length; at += CHUNK_BYTES) yield bytes.subarray(at, Math.min(bytes.length, at + CHUNK_BYTES))
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}
