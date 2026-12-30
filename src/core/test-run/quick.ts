/**
 * "Test this game": a 60-second run of the emulator on a copy of the game, with the probe presses, judged by
 * verdict.ts. Pure apart from the harness it starts. The caller gives the game bytes (read from the card or a copy
 * of it) and the system; this file never touches the card and never names a computer path to the window.
 * The result always carries the limit: the run is in mGBA on this computer, not on the handheld.
 */
import { FRAMES_PER_SECOND, sha256Hex, type SystemId } from './rules.js'
import { runNative } from './native.js'
import { probePresses, type Verdict } from './verdict.js'
import type { HarnessLookup } from './locate.js'

export const NOT_ON_HANDHELD = 'Tested in mGBA on this computer, not on your handheld'
export const QUICK_TEST_SECONDS = 60

/** The words a person sees for each headline. "Can't tell" is never called broken. */
export const HEADLINE_WORDS: Record<Verdict['headline'], string> = {
  starts: 'Starts',
  'picture-changes': 'Starts',
  'gets-past-title': 'Gets past the title',
  'stops-here': 'Stops here',
  "can't-tell": "Can't tell",
}

export type QuickResult =
  | { ok: true; headline: string; text: string; limit: string; stopsAtSeconds: number | null; verdict: Verdict }
  | { ok: false; text: string }

export async function quickTest(opts: {
  harness: HarnessLookup
  game: Uint8Array
  system: SystemId
  signal?: AbortSignal
}): Promise<QuickResult> {
  if (!opts.harness.ok) return { ok: false, text: opts.harness.text }
  const frames = QUICK_TEST_SECONDS * FRAMES_PER_SECOND
  try {
    const r = await runNative({
      harnessPath: opts.harness.path,
      game: opts.game,
      system: opts.system,
      presses: probePresses(frames),
      frames,
      expectedSha256: sha256Hex(opts.game),
      signal: opts.signal,
    })
    const v = r.verdict
    return {
      ok: true,
      headline: HEADLINE_WORDS[v.headline],
      text: v.text,
      limit: NOT_ON_HANDHELD,
      stopsAtSeconds: v.stopsAtFrame === null ? null : v.stopsAtFrame / FRAMES_PER_SECOND,
      verdict: v,
    }
  } catch {
    // The run could not finish (the harness failed to start, or it was stopped). Say so; never guess a result.
    return { ok: false, text: "Can't tell: the test did not finish." }
  }
}
