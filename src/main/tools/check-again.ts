import { app } from 'electron'
import { checkAgainLog, type CheckAgainResult, type CheckLine } from '../../core/written-log'
import type { MainTool, ToolAction } from '../../core/tool-types'

/*
 * "Check again" (issue #356). Compares the files the app wrote to this card last time with the card as it is now.
 * Reads only. The list lives on this computer, next to the app's other data, never on the card. The window gets
 * sentences and card-relative names, never computer paths.
 *
 * What it can't tell: the computer may still hold a copy in memory. Take the card out, put it back, then press
 * "Check again" so the card is read afresh. The app can't skip that memory on every system (see verified-write.ts).
 */

const SHOWN_LINES = 200

const STATUS_WORDS: Record<CheckLine['status'], string> = {
  same: 'matches',
  different: 'differs from what was written',
  missing: 'is missing from the card',
  unreadable: 'could not be read from the card',
  'partition-missing': 'is on a part of the card that is not there now'
}

export interface CheckAgainView {
  sentences: string[]
  lines: Array<{ name: string; text: string }>
  shown: number
  total: number
}

/** Words for the window. Pure, so tests can read the sentences. */
export function viewOf(result: CheckAgainResult): CheckAgainView {
  if (result.card === null) {
    return { sentences: ['This card has no partition sizes to go on, so it cannot be checked.'], lines: [], shown: 0, total: 0 }
  }
  if (result.logDamaged) {
    return {
      sentences: ['The list of what was written to this card is damaged, so nothing is said about the card. Write to the card again to start a new list.'],
      lines: [],
      shown: 0,
      total: 0
    }
  }
  if (result.logged === 0) {
    return { sentences: ['Nothing has been written to this card from this computer yet, so there is nothing to compare.'], lines: [], shown: 0, total: 0 }
  }
  const differ = result.lines.filter((l) => l.status !== 'same').length
  const sentences = [
    `Checked ${result.logged} files from the list. ${result.same} match the card.`,
    differ === 0
      ? 'Every file matches what was written.'
      : `${differ} ${differ === 1 ? 'file does' : 'files do'} not match. Look at the list below before you use this card.`,
    'The card was read again just now. If the card was not taken out and put back before this check, the computer may have used its own memory for some files.'
  ]
  const shown = result.lines.slice(0, SHOWN_LINES)
  return {
    sentences,
    lines: shown.map((line) => ({
      name: line.partition ? `${line.partition}/${line.name}` : line.name,
      text: STATUS_WORDS[line.status]
    })),
    shown: shown.length,
    total: result.lines.length
  }
}

const look: ToolAction = async (context) => {
  const result = await checkAgainLog(context.drive, `${app.getPath('userData')}/written-logs`)
  return viewOf(result)
}

export const tool: MainTool = {
  id: 'check-again',
  actions: { look }
}
