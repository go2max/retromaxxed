/**
 * "Does the emulator load this save?" Reads the card and judges each save against the rules the repository knows.
 * Read only: never writes, moves or deletes anything.
 *
 * What the rules are based on:
 * - In-game saves and save states: the emulator looks beside its game, in the same console folder, with the same
 *   name before the extension. A save with no game beside it is most likely not loaded.
 * - Sizes: only where data/save-pairs.json lists them for a console (GBA). Anywhere else the size is "not known".
 * - PSP: saves are folders under a SAVEDATA folder. Two places are known: psp/PSP/SAVEDATA (and psp/SAVEDATA), and
 *   psp/ppsspp/PSP/SAVEDATA (dArkOS). Any other SAVEDATA place is "not known", never "fine".
 * - Memory-card files (.mcr, .mcd): where the emulator keeps them is not known here.
 *
 * Verdicts are graded. "fits" means every rule the app knows about passed; what it could not check is said in the
 * reason. "problem" means a known rule is broken. "not-known" means the app has no rule to check against, or a file
 * couldn't be read. A healthy card is never reported as "fine" for something that wasn't checked.
 */
import { SAVE_PAIRS, type SavePair } from './save-convert'
import { readSaves, type SaveEntry } from './save-list'
import type { Drive } from './types'

export type PlaceVerdict = 'fits' | 'problem' | 'not-known'

export interface SaveJudgement {
  /** The save's key from save-list, for the window to pick it out. Never a path. */
  key: string
  /** The game's title when one matches, else the save's own name without its extension. */
  name: string
  verdict: PlaceVerdict
  /** One plain sentence. */
  reason: string
}

export interface SavePlaceReport {
  /** 'unreadable' when the saves could not be listed at all: then nothing is said to fit. */
  status: 'checked' | 'unreadable'
  counted: number
  fits: number
  notKnown: number
  problems: { name: string; reason: string }[]
  /** One short line for the result page. */
  line: string
}

/** The PSP places the repository knows, lower case, as the save's group path inside the psp folder. */
const KNOWN_PSP_PLACES = ['psp/savedata/', 'ppsspp/psp/savedata/']

export { MAX_NAMED_PROBLEMS } from './save-place-words'
import { MAX_NAMED_PROBLEMS } from './save-place-words'

const plural = (n: number, one: string, many: string): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

function nameOf(entry: SaveEntry): string {
  if (entry.game) return entry.game
  const last = entry.group.split('/').pop() ?? entry.group
  return last.replace(/\.[^.]*$/, '') || last
}

function pairFor(folder: string, file: string, pairs: SavePair[]): SavePair | null {
  const lower = file.toLowerCase()
  return pairs.find((p) => p.folder === folder.toLowerCase() && p.extensions.some((ext) => lower.endsWith(ext))) ?? null
}

/** Judges one save. Pure: `pairs` is passed in so the tests can use their own. */
export function judgeSave(entry: SaveEntry, pairs: SavePair[] = SAVE_PAIRS): SaveJudgement {
  const name = nameOf(entry)
  const done = (verdict: PlaceVerdict, reason: string): SaveJudgement => ({ key: entry.key, name, verdict, reason })

  if (entry.state === 'unreadable') return done('not-known', "A file couldn't be read, so this save was not checked.")
  if (entry.state === 'too-big') return done('not-known', 'A file is too big to check here, so this save was not checked.')
  if (entry.state === 'empty') return done('problem', 'Every file is empty, so there is nothing for the emulator to load.')

  if (entry.kind === 'psp-save') {
    const place = entry.group.toLowerCase()
    if (KNOWN_PSP_PLACES.some((p) => place.startsWith(p))) {
      return done('fits', 'In the PSP save folder. Name and size are not checked for PSP.')
    }
    return done('not-known', 'In a SAVEDATA folder the app has no rule for, so where PSP looks for it is not known.')
  }

  if (entry.kind === 'memory-card') {
    return done('not-known', "Memory-card files: the app doesn't know where this emulator keeps them.")
  }

  // In-game saves and save states: the emulator looks beside its game.
  if (entry.game === null) {
    return done('problem', 'No game with this name sits beside it. The emulator most likely looks beside the game, so this save is most likely not used.')
  }

  const single = entry.files.length === 1 ? entry.files[0] : undefined
  const pair = single ? pairFor(entry.folder, single.rel, pairs) : null
  if (pair && pair.sizes && single) {
    if (!pair.sizes.includes(single.bytes)) {
      return done('problem', `${single.bytes.toLocaleString('en-US')} bytes is not a size this console's save uses (${pair.sizes.join(', ')} bytes).`)
    }
    return done('fits', 'Beside its game, and the size fits. Most likely loaded.')
  }
  return done('fits', 'Beside its game. Most likely loaded. The size is not checked: no size rule is known for this console.')
}

/** The one-line summary for the result page. Never says "fine" for something that wasn't checked. */
export function savePlaceLine(report: Omit<SavePlaceReport, 'line'>): string {
  if (report.status === 'unreadable') return "Couldn't check where the saves are, so nothing is said about them."
  if (report.counted === 0) return 'No saves on this card to check.'
  const unchecked = report.notKnown > 0 ? ` ${plural(report.notKnown, 'save', 'saves')} could not be fully checked.` : ''
  if (report.problems.length > 0) {
    const named = report.problems
      .slice(0, MAX_NAMED_PROBLEMS)
      .map((p) => `${p.name}: ${p.reason}`)
      .join(' ')
    const more = report.problems.length > MAX_NAMED_PROBLEMS ? ` And ${report.problems.length - MAX_NAMED_PROBLEMS} more.` : ''
    return `${plural(report.problems.length, 'save', 'saves')} may not load. ${named}${more}${unchecked}`
  }
  if (report.notKnown === 0) return `All ${plural(report.counted, 'save', 'saves')} passed the checks the app has.`
  return `${plural(report.fits, 'save', 'saves')} passed the checks the app has.${unchecked}`
}

/** Judges every save on the card. Looks only; never throws. A card that can't be listed gives 'unreadable'. */
export async function checkSavePlace(drive: Drive): Promise<SavePlaceReport> {
  let listing
  try {
    listing = await readSaves(drive)
  } catch {
    return withLine({ status: 'unreadable', counted: 0, fits: 0, notKnown: 0, problems: [] })
  }
  const judged = listing.saves.map((s) => judgeSave(s))
  const problems = judged.filter((j) => j.verdict === 'problem').map((j) => ({ name: j.name, reason: j.reason }))
  return withLine({
    status: 'checked',
    counted: judged.length,
    fits: judged.filter((j) => j.verdict === 'fits').length,
    notKnown: judged.filter((j) => j.verdict === 'not-known').length,
    problems
  })
}

function withLine(base: Omit<SavePlaceReport, 'line'>): SavePlaceReport {
  return { ...base, line: savePlaceLine(base) }
}
