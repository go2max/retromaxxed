/**
 * Plain verdicts for one emulator run, from its per-frame samples and the presses that were sent.
 * Pure code: no emulator, no files. Every verdict says what it is based on, and "can't tell" is the default
 * when the evidence is missing. See docs/game-test-run.md, "Verdicts".
 */
import { FRAMES_PER_SECOND, type Button, type FrameSample, type Press, type Stuck } from './rules.js'

export type Headline =
  | 'starts'
  | 'picture-changes'
  | 'gets-past-title'
  | 'stops-here'
  | "can't-tell"

export interface Verdict {
  headline: Headline
  /** Plain sentence for the person. */
  text: string
  /** Frame where the game was last seen to change, if any. */
  lastChangeFrame: number | null
  /** Frame where a freeze is reported, if any. */
  stopsAtFrame: number | null
  /** Did the run get past the console's own boot logo? Always "can't tell" without a boot ROM (see docs). */
  logo: 'can\'t tell'
  /** Did the picture change after a Start or A press that came after a still picture? */
  reactsToStartOrA: boolean
  pictureChanges: number
  /** Number of frames the core really ran. */
  framesRun: number
}

/** The eight buttons the probe presses. A freeze is only called when all eight got no reaction. */
export const PROBE_BUTTONS: readonly Button[] = ['START', 'A', 'B', 'SELECT', 'UP', 'DOWN', 'LEFT', 'RIGHT']
/** A reaction must come this soon after the press. */
const REACT_FRAMES = 2 * FRAMES_PER_SECOND
/** The picture must have been still this long before the press, so the reaction is to the press. */
const STILL_BEFORE = 2 * FRAMES_PER_SECOND

export function judgeRun(input: {
  samples: FrameSample[]
  presses: Press[]
  framesRun: number
  stuck: Stuck | null
  /** True when the run ended with an error in the core or the engine. */
  coreError: boolean
}): Verdict {
  const { samples, presses, framesRun, stuck } = input
  const picChanges: number[] = []
  for (let i = 1; i < samples.length; i++) {
    if (samples[i]!.pictureHash !== samples[i - 1]!.pictureHash) picChanges.push(samples[i]!.frame)
  }
  const lastChange = picChanges.length ? picChanges[picChanges.length - 1]! : null
  const pictureChanges = picChanges.length

  // Start or A pressed after a still picture, then the picture moves within REACT_FRAMES.
  let reacts = false
  for (const p of presses) {
    if (!p.down || (p.button !== 'START' && p.button !== 'A')) continue
    const stillSince = lastChangeBefore(picChanges, p.frame)
    const stillFor = p.frame - stillSince
    if (stillFor < STILL_BEFORE) continue
    if (picChanges.some((f) => f >= p.frame && f <= p.frame + REACT_FRAMES)) reacts = true
  }

  const base = {
    logo: "can't tell" as const,
    reactsToStartOrA: reacts,
    pictureChanges,
    framesRun,
    lastChangeFrame: lastChange,
  }

  if (input.coreError) {
    return { ...base, headline: "can't-tell", text: "Can't tell: the emulator stopped with an error.", stopsAtFrame: null }
  }
  if (framesRun === 0) {
    return { ...base, headline: "can't-tell", text: "Can't tell: no frames ran.", stopsAtFrame: null }
  }

  if (stuck) {
    const from = stuck.lastActivityFrame
    const tried = new Set<Button>()
    for (const p of presses) if (p.down && p.frame > from && p.frame <= stuck.stuckAtFrame) tried.add(p.button)
    const allTried = PROBE_BUTTONS.every((b) => tried.has(b))
    if (allTried && reacts) {
      return {
        ...base,
        headline: 'gets-past-title',
        text: `Gets past the title, then stops here at ${(stuck.stuckAtFrame / FRAMES_PER_SECOND).toFixed(1)} s of game time: the screen no longer changes and no button gets a reaction.`,
        stopsAtFrame: stuck.stuckAtFrame,
      }
    }
    if (allTried) {
      return {
        ...base,
        headline: 'stops-here',
        text: `Stops here at ${(stuck.stuckAtFrame / FRAMES_PER_SECOND).toFixed(1)} s of game time: no change of picture, sound or game state, and no reaction to any button.`,
        stopsAtFrame: stuck.stuckAtFrame,
      }
    }
    return {
      ...base,
      headline: "can't-tell",
      text: "Can't tell: the picture stopped changing, but not every button was tried, so it may be waiting on a screen.",
      stopsAtFrame: null,
    }
  }

  if (reacts) {
    return { ...base, headline: 'gets-past-title', text: 'Gets past the title: the picture changed after Start or A.', stopsAtFrame: null }
  }
  if (pictureChanges >= 2) {
    return { ...base, headline: 'picture-changes', text: 'Starts: the picture changes.', stopsAtFrame: null }
  }
  if (framesRun >= FRAMES_PER_SECOND) {
    return { ...base, headline: 'starts', text: 'Starts, but the picture did not change, and no button got a reaction.', stopsAtFrame: null }
  }
  return { ...base, headline: "can't-tell", text: "Can't tell: too few frames to judge.", stopsAtFrame: null }
}

function lastChangeBefore(changes: number[], frame: number): number {
  let last = 0
  for (const f of changes) {
    if (f < frame) last = f
    else break
  }
  return last
}

/**
 * The probe: every second, one button goes down for a few frames, cycling through all eight buttons, so every
 * window of 10 seconds has all eight tried. Used when a person has not given a recording.
 */
export function probePresses(frames: number): Press[] {
  const order = PROBE_BUTTONS
  const out: Press[] = []
  let k = 0
  for (let f = FRAMES_PER_SECOND; f + 5 < frames; f += FRAMES_PER_SECOND) {
    const button = order[k % order.length]!
    out.push({ frame: f, button, down: true })
    out.push({ frame: f + 5, button, down: false })
    k++
  }
  return out
}

