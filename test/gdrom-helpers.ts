import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import { ChdReader, FRAME_BYTES, SECTOR_BYTES, swapPairs } from '../src/core/chd'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'
import { SAMPLE_GDI, sampleFiles, SAMPLE_TRACKS } from './fixtures/gdrom/sample'

/* Shared by the GD-ROM test files. Made-up sectors only (test/fixtures/gdrom/sample.ts). */

export const haveChdman = spawnSync('which', ['chdman']).status === 0
export const FIXTURE = join(__dirname, 'fixtures', 'gdrom', 'made-by-chdman.chd')
export const HIGH_DENSITY = 45000
/** 45000 + 150 + 2 (track 2 padded to 4 frames) + 30 + 2 (track 3 padded to 4 frames). */
export const LOGICAL_FRAMES = 45184

export interface Card {
  root: string
  games: string
  drive: Drive
}

/** A new card in the system's temp folder with a games partition, and a dreamcast folder in it. */
export async function newCard(): Promise<Card> {
  const root = await mkdtemp(join(tmpdir(), 'studio-gdrom-'))
  const games = join(root, 'EASYROMS')
  await mkdir(join(games, 'dreamcast'), { recursive: true })
  const drive: Drive = {
    id: 'gdrom-card',
    name: 'GD-ROM card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
  }
  return { root, games, drive }
}

/** Writes the sample disc into dreamcast/ under a game name, with an optional sheet and file changes. */
export async function putSample(card: Card, name = 'Dream Game (USA)', change: (files: Map<string, Buffer>) => void = () => {}): Promise<void> {
  const files = sampleFiles()
  change(files)
  await writeFile(join(card.games, 'dreamcast', `${name}.gdi`), SAMPLE_GDI)
  for (const [file, bytes] of files) await writeFile(join(card.games, 'dreamcast', file), bytes)
}

/** The logical image a CHD of the sample disc must hold: track data (audio with pairs swapped) and zero padding. */
export function expectedImage(files: Map<string, Buffer>): Buffer {
  const out = Buffer.alloc(LOGICAL_FRAMES * SECTOR_BYTES)
  let at = 0
  for (const t of SAMPLE_TRACKS) {
    const data = Buffer.from(files.get(t.name)!)
    if (t.audio) swapPairs(data)
    data.copy(out, at)
    // Track 1 is padded with zeros up to the high-density area; every track is padded to a multiple of 4 frames.
    const frames = t.number === 1 ? HIGH_DENSITY : t.frames
    at += frames * SECTOR_BYTES
    at += ((4 - (frames % 4)) % 4) * SECTOR_BYTES
  }
  return out
}

/** Decodes every frame of a CHD into sectors (2352 bytes each); counts any subcode byte that is not zero. */
export async function decodeSectors(path: string): Promise<{ tracks: string[]; frames: number; sectors: Buffer; subcodeBytes: number }> {
  const reader = await ChdReader.open(path)
  try {
    const frames = reader.info.logicalFrames
    const sectors = Buffer.alloc(frames * SECTOR_BYTES)
    let subcodeBytes = 0
    for (let h = 0; h < reader.info.hunkCount; h++) {
      const hunk = await reader.readHunk(h)
      for (let f = 0; f < 8 && h * 8 + f < frames; f++) {
        const frame = h * 8 + f
        sectors.set(hunk.subarray(f * FRAME_BYTES, f * FRAME_BYTES + SECTOR_BYTES), frame * SECTOR_BYTES)
        for (const b of hunk.subarray(f * FRAME_BYTES + SECTOR_BYTES, (f + 1) * FRAME_BYTES)) if (b !== 0) subcodeBytes++
      }
    }
    return {
      tracks: reader.info.tracks.map((t) => `${t.number}|${t.type}|${t.frames}|${t.pad}`),
      frames,
      sectors,
      subcodeBytes
    }
  } finally {
    await reader.close()
  }
}

/** Compares decoded sectors with the made-up disc: each track's frames first (named when they differ), then all. */
export function expectSameTracks(decoded: Buffer, files: Map<string, Buffer>): void {
  const want = expectedImage(files)
  expect(decoded.length).toBe(want.length)
  // Frame ranges of the tracks' data as the CHD holds them: track 1 with its pad, track 2, track 3.
  const regions: [string, number, number][] = [
    ['track 1', 0, HIGH_DENSITY],
    ['track 2', HIGH_DENSITY, 150],
    ['track 3', HIGH_DENSITY + 152, 30]
  ]
  for (const [name, start, frames] of regions) {
    const a = start * SECTOR_BYTES
    const b = (start + frames) * SECTOR_BYTES
    expect(decoded.subarray(a, b).equals(want.subarray(a, b)), name).toBe(true)
  }
  expect(decoded.equals(want)).toBe(true)
}

export function ctx(card: Card, controller = new AbortController()): ToolContext & { record: ReturnType<typeof vi.fn> } {
  return {
    drive: card.drive,
    vault: card.root,
    signal: controller.signal,
    progress: () => {},
    change: async (task) => task(),
    record: vi.fn(async () => {}),
    askSave: async () => null,
    askOpen: async () => []
  } as ToolContext & { record: ReturnType<typeof vi.fn> }
}
