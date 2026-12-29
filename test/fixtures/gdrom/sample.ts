import { pathToFileURL } from 'node:url'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

/*
 * A made-up Dreamcast (GD-ROM) disc: three tracks, as chdman 0.264 was checked with. Deterministic, no real game.
 *   track 1: 100 data frames, the boot header in sector 0; the rest of the single-density area is zero padding
 *   track 2: 150 data frames, starting at frame 45000 (the high-density area)
 *   track 3: 30 audio frames, directly after track 2 (frame 45150)
 * The sectors have no parity bytes: chdman and this app store them as they are.
 *
 * Run as a script to write the files (used once to make test/fixtures/gdrom/made-by-chdman.chd):
 *   node --experimental-strip-types test/fixtures/gdrom/sample.ts <folder>
 */

export const SAMPLE_GDI = '3\n1 0 4 2352 track01.bin 0\n2 45000 4 2352 track02.raw 0\n3 45150 0 2352 track03.raw 0\n'
export const SAMPLE_HEADER = 'SEGA SEGAKATANA '
export const SAMPLE_TRACKS = [
  { name: 'track01.bin', frames: 100, audio: false, number: 1 },
  { name: 'track02.raw', frames: 150, audio: false, number: 2 },
  { name: 'track03.raw', frames: 30, audio: true, number: 3 }
]

/** One made-up sector. Data sectors have a sync header and mode 1; the bytes repeat with a period, so they compress. */
export function sampleSector(audio: boolean, frame: number, track: number): Buffer {
  const s = Buffer.alloc(2352)
  if (!audio) {
    s.set([0, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0], 0)
    s[15] = 1
  }
  for (let i = audio ? 0 : 16; i < 2352; i++) s[i] = (frame * 7 + i * 3 + track * 11) % 251
  if (!audio && frame === 0 && track === 1) s.write(SAMPLE_HEADER, 16, 'latin1')
  return s
}

/** The three track files, by name, exactly as the sheet names them. */
export function sampleFiles(): Map<string, Buffer> {
  const out = new Map<string, Buffer>()
  for (const t of SAMPLE_TRACKS) {
    const parts: Buffer[] = []
    for (let f = 0; f < t.frames; f++) parts.push(sampleSector(t.audio, f, t.number))
    out.set(t.name, Buffer.concat(parts))
  }
  return out
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2]
  if (!dir) throw new Error('Give a folder to write the files to.')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'sample.gdi'), SAMPLE_GDI)
  for (const [name, bytes] of sampleFiles()) writeFileSync(join(dir, name), bytes)
}
