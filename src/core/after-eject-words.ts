import type { AfterEject } from './types'

/** Most names listed in one line. The rest are counted. */
const NAMES_SHOWN = 20

function names(list: string[]): string {
  const shown = list.slice(0, NAMES_SHOWN).map((n) => `"${n}"`).join(', ')
  return list.length > NAMES_SHOWN ? `${shown} and ${list.length - NAMES_SHOWN} more` : shown
}

/**
 * The words for the notice on a card's page. Null means nothing to say: only a missing or different file is shown.
 * "Couldn't check" and "changed after the eject" are said in plain words, apart from "different".
 */
export function afterEjectNotice(outcome: AfterEject): { heading: string; lines: string[] } | null {
  if (outcome.status !== 'checked') return null
  if (outcome.missing.length === 0 && outcome.different.length === 0) return null
  const lines: string[] = []
  if (outcome.missing.length > 0) lines.push(`Not on the card: ${names(outcome.missing)}.`)
  if (outcome.different.length > 0) lines.push(`Not what the change wrote: ${names(outcome.different)}. The file may have been changed or damaged.`)
  if (outcome.changedSince.length > 0) {
    lines.push(`Changed after the eject, most likely on purpose, so not counted as an error: ${names(outcome.changedSince)}.`)
  }
  if (outcome.couldNotCheck.length > 0) {
    lines.push(`Couldn't check ${outcome.couldNotCheck.length}: ${names(outcome.couldNotCheck)}. That is not the same as different.`)
  }
  if (outcome.timedOut) lines.push('The check ran out of time before it reached every file.')
  return { heading: `Files from "${outcome.title}" after eject`, lines }
}
