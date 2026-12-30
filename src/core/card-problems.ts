/**
 * One list of the card's problems, worst first (#356). It only reads what the existing checks already found:
 *   - the exFAT file-list check (write-gate.ts, via exfat-check.ts): damaged file list, improper shut-down;
 *   - the damaged-files check (card-scan.ts): damaged and worth-a-look files, and what could not be read;
 *   - the Space Saver lines (space-saver.ts): duplicates and Mac leftovers;
 *   - the clock question (clock-match.ts): wrong clock or time zone.
 * Nothing here checks a card again, and nothing here reads a file, a path or a name.
 *
 * Rules:
 *   - "Couldn't read", "stopped" and "not run" are unknown, never fine.
 *   - A problem is listed with what to do and the tool that helps. Unknown items come after all problems.
 *   - A check that ran and found nothing is listed as "ok" by its title only, so "fine" is said only for checks that ran.
 *   - Only counts and plain words: no file names, no paths.
 */
import { DIRTY_SENTENCE } from './exfat-check'
import type { HealthResult } from './card-scan'
import type { SpaceLine, SpaceSaverReport } from './space-saver'
import { clockAsk } from './clock-match'
import type { PartitionCheck } from './write-gate'

export type ProblemId = 'card-files' | 'damaged-files' | 'worth-a-look' | 'shut-down' | 'wrong-clock' | 'duplicates' | 'mac-leftovers' | 'save-settings' | 'card-read'

export interface ProblemLink {
  /** A tool id in src/main/tools. Null when no tool has a link yet. */
  toolId: string
  label: string
}

export interface Problem {
  id: ProblemId
  /** 0 is worst. Unknown items have their own rank, used only after every problem. */
  rank: number
  status: 'problem' | 'unknown'
  title: string
  /** One plain sentence: what was found, or what could not be checked. */
  sentence: string
  /** How many files, partitions or lines it is about; null when it is not a count. */
  count: number | null
  /** One short line, for the "couldn't check" group. Only on unknown items. */
  short?: string
  /** What to do, in plain words. */
  what: string
  link: ProblemLink | null
}

export interface ClockInput {
  now: number
  computer: string | null
  known: readonly string[]
  setClock: boolean
  cardZone: string | null
  helperOnCard: boolean
}

export interface ProblemInputs {
  /** Undefined: not run. Null: the check could not run at all. */
  partitions?: PartitionCheck[] | null
  health?: HealthResult | null
  space?: SpaceSaverReport | null
  /** Undefined: the clock was not asked here. Null: it could not be read. */
  clock?: ClockInput | null
  /** Undefined: not asked. Null: no settings report on the card. savesOnClose null: the report does not say. */
  saves?: { savesOnClose: boolean | null } | null
}

export interface ProblemList {
  /** Problems first (worst first), then unknown items (worst first). */
  items: Problem[]
  /** Titles of the checks that ran and found nothing. */
  ok: string[]
  /** Facts that apply to the whole list. */
  notes: string[]
}

const RANK: Record<ProblemId, number> = {
  'card-files': 0,
  'damaged-files': 1,
  'shut-down': 2,
  'wrong-clock': 3,
  duplicates: 4,
  'mac-leftovers': 5,
  'save-settings': 6,
  'worth-a-look': 7,
  'card-read': 8,
}

const MB = 1024 * 1024
const TITLES = {
  'card-files': 'Card file list',
  'damaged-files': 'Damaged files',
  'shut-down': 'Shut-down',
  'wrong-clock': 'Clock',
  duplicates: 'Duplicate games',
  'mac-leftovers': 'Mac leftovers',
  'save-settings': 'Save settings',
} as const

export const SAVE_SETTINGS_NOTE = 'Save settings come from the handheld app\'s report at its last start. "Why no save" looks at each game.'
export const CLOCK_NOT_ASKED_NOTE = 'The clock is not in this list, because it was not asked here. Check it on the Handheld tab.'

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n.toLocaleString('en-US')} ${many}`)

/** Builds the one list. Pure: give it the results the checks already made. */
export function buildProblemList(input: ProblemInputs): ProblemList {
  const items: Problem[] = []
  const ok: string[] = []
  const notes: string[] = []
  const add = (p: Problem) => items.push(p)

  // 1. The card's file list (exFAT). Undefined or null: it could not be read, so it is unknown.
  if (input.partitions === undefined || input.partitions === null) {
    add(unknown('card-files', TITLES['card-files'], "Couldn't check the card's file list.", 'Try the check again. Until it runs, this card is not known to be fine.', { toolId: 'card-errors', label: 'Card errors' }))
  } else {
    const parts = input.partitions
    const blocked = parts.filter((c) => c.verdict === 'dont-write').length
    const couldNot = parts.filter((c) => c.verdict === 'could-not-check').length
    const dirty = parts.filter((c) => c.lines.some((l) => l.startsWith(DIRTY_SENTENCE))).length
    if (blocked > 0) {
      add({
        id: 'card-files',
        rank: RANK['card-files'],
        status: 'problem',
        title: TITLES['card-files'],
        sentence: 'The card keeps its files in a way that can lose or hide some of them.',
        count: blocked,
        what: 'Make a full backup on the Backup tab before you change anything on this card.',
        link: { toolId: 'card-errors', label: 'Card errors' },
      })
    }
    if (couldNot > 0) add(unknown('card-files', TITLES['card-files'], "Couldn't check the card's file list.", 'Try the check again. Until it runs, this card is not known to be fine.', { toolId: 'card-errors', label: 'Card errors' }))
    if (dirty > 0) {
      add({
        id: 'shut-down',
        rank: RANK['shut-down'],
        status: 'problem',
        title: TITLES['shut-down'],
        sentence: 'The card was not closed properly the last time it was used. Most likely the handheld was switched off while it was on.',
        count: dirty,
        what: 'Turn the handheld off from its own menu, wait until the screen is dark, then take the card out. Back up the card if it keeps happening.',
        link: { toolId: 'card-errors', label: 'Card errors' },
      })
    }
    if (blocked === 0 && couldNot === 0 && dirty === 0) ok.push(TITLES['card-files'])
    if (blocked === 0 && couldNot === 0 && dirty === 0 && parts.length === 0) notes.push('This card has no exFAT partition, so there is no file list to check.')
  }

  // 2. Damaged files and what could not be read.
  const health = input.health
  if (health === undefined || health === null) {
    add(unknown('card-read', TITLES['damaged-files'], "Couldn't check the files for damage.", 'Run the damaged-files check on the Check-up page again.', { toolId: 'check-up', label: 'Check-up: damaged files' }))
  } else {
    const damaged = health.findings.filter((f) => f.severity === 'damaged').length
    const worth = health.findings.filter((f) => f.severity === 'worth-a-look').length
    if (damaged > 0) {
      add({
        id: 'damaged-files',
        rank: RANK['damaged-files'],
        status: 'problem',
        title: TITLES['damaged-files'],
        sentence: `${plural(damaged, 'file', 'files')} ${damaged === 1 ? 'is' : 'are'} damaged: shorter than the header says, or not what the name says.`,
        count: damaged,
        what: health.many
          ? 'Back up what is on this card first. Then check each damaged file. If new ones keep appearing after you copy files again, the card itself may be the cause.'
          : 'Back up the card first. Then copy each damaged file again from its original download and check it.',
        link: { toolId: 'check-up', label: 'Check-up: damaged files' },
      })
    }
    if (worth > 0) {
      add({
        id: 'worth-a-look',
        rank: RANK['worth-a-look'],
        status: 'problem',
        title: 'Files worth a look',
        sentence: `${plural(worth, 'file', 'files')} may be damaged. ${worth === 1 ? 'It is' : 'They are'} not certainly broken.`,
        count: worth,
        what: 'Start the game. If it does not start, copy it again from its original download.',
        link: { toolId: 'check-up', label: 'Check-up: damaged files' },
      })
    }
    if (health.stopped) {
      const why = health.stoppedBecause === 'file-limit' ? 'the file limit was reached' : 'you stopped it'
      add(unknown('card-read', TITLES['damaged-files'], `The damaged-files check stopped early (${why}). The rest of the card is not checked.`, 'Run the check again on a smaller folder of the card, or let it finish.', { toolId: 'check-up', label: 'Check-up: damaged files' }, health.checked))
    }
    if (health.couldNotRead.length > 0) {
      add(unknown('card-read', TITLES['damaged-files'], `${plural(health.couldNotRead.length, 'file or folder', 'files or folders')} could not be read, so ${health.couldNotRead.length === 1 ? 'it is' : 'they are'} not checked. This is not the same as fine.`, 'Copy the card to this computer, then check the copy, or check the card on another computer.', { toolId: 'check-up', label: 'Check-up: damaged files' }, health.couldNotRead.length))
    }
    if (damaged === 0 && worth === 0 && !health.stopped && health.couldNotRead.length === 0) ok.push(TITLES['damaged-files'])
  }

  // 3. Clock: a wrong clock or time zone. Undefined: not asked here.
  if (input.clock === null) {
    add(unknown('card-read', TITLES['wrong-clock'], "Couldn't read the handheld's clock.", 'Open the Handheld tab and look at the clock line there.', null))
  } else if (input.clock) {
    const state = clockAsk(input.clock)
    if (state.ask) {
      add({
        id: 'wrong-clock',
        rank: RANK['wrong-clock'],
        status: 'problem',
        title: TITLES['wrong-clock'],
        sentence: 'The handheld\'s clock or time zone is not set to this computer\'s. Saves and games get wrong dates.',
        count: null,
        what: 'Set the clock and time zone on the Handheld tab. Until then, do not judge which save is newer by its date.',
        link: null,
      })
    } else ok.push(TITLES['wrong-clock'])
  } else notes.push(CLOCK_NOT_ASKED_NOTE)

  // 4. Space Saver lines: duplicates and Mac leftovers.
  if (input.space === undefined || input.space === null) {
    add(unknown('card-read', TITLES.duplicates, "Couldn't check for duplicates or Mac leftovers.", 'Run Space Saver again.', { toolId: 'space-saver', label: 'Space Saver' }))
  } else {
    // One entry per kind: a kind that appears twice in the report is counted once, from its first line.
    const seen = new Set<string>()
    for (const line of input.space.lines) {
      if (line.id !== 'duplicates' && line.id !== 'mac-leftovers') continue
      if (seen.has(line.id)) continue
      seen.add(line.id)
      const mapped = spaceProblem(line)
      if (mapped) add(mapped)
      else if (line.status === 'nothing') ok.push(TITLES[line.id])
    }
  }

  // 5. Save settings: the handheld app's report says whether in-game saves are only written on closing.
  if (input.saves === undefined) {
    // not asked: nothing to say
  } else if (input.saves === null || input.saves.savesOnClose === null) {
    add(unknown('card-read', TITLES['save-settings'], "The handheld's settings do not say when in-game saves are written, so this is not known.", 'Open the Saves tab and read the note there. Until the settings say, this is not known to be fine.', { toolId: 'why-no-save', label: 'Why no save' }))
  } else if (input.saves.savesOnClose) {
    add({
      id: 'save-settings',
      rank: RANK['save-settings'],
      status: 'problem',
      title: TITLES['save-settings'],
      sentence: 'In-game saves are only written to the card when you close the game. If the handheld stops suddenly, that progress can be lost.',
      count: null,
      what: 'Turn on "Write in-game saves to the card" in the handheld app\'s settings, under Saving.',
      link: { toolId: 'why-no-save', label: 'Saves: the setting' },
    })
  } else ok.push(TITLES['save-settings'])
  notes.push(SAVE_SETTINGS_NOTE)
  items.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'problem' ? -1 : 1
    return a.rank - b.rank
  })
  return { items, ok, notes }
}

function unknown(id: ProblemId, title: string, sentence: string, what: string, link: ProblemLink | null, count: number | null = null): Problem {
  return { id, rank: RANK[id], status: 'unknown', title, sentence, count, what, link: link && link.toolId ? link : null, short: `${title}: ${shortWords(sentence)}` }
}

/** The few words an unknown item needs in the "couldn't check" group. */
function shortWords(sentence: string): string {
  if (/stopped early/.test(sentence)) return 'stopped early, the rest not checked'
  if (/could not be read, so/.test(sentence)) return 'some files not read, so not known'
  if (/not say when/.test(sentence)) return 'not known from the settings'
  if (/read the|couldn't read|Couldn't read/i.test(sentence)) return "couldn't be read"
  return "couldn't be checked"
}

function spaceProblem(line: SpaceLine): Problem | null {
  // Only two Space Saver lines are in this list. Other lines (unused pictures and videos) are not problems here.
  if (line.id !== 'duplicates' && line.id !== 'mac-leftovers') return null
  const id: 'duplicates' | 'mac-leftovers' = line.id
  const size = line.bytes >= MB ? `${(line.bytes / MB).toFixed(1)} MB` : `${Math.max(1, Math.round(line.bytes / 1024))} KB`
  if (line.status === 'unreadable') {
    return unknown('card-read', TITLES[id], `Couldn't read the ${id === 'duplicates' ? 'duplicate games' : 'Mac leftovers'} list, so it is not known. This is not the same as fine.`, 'Run Space Saver again.', { toolId: 'space-saver', label: 'Space Saver' })
  }
  if (id === 'duplicates' && (line.undecided ?? 0) > 0) {
    // Groups the app can't choose for: listed even when nothing can be put away, so the person sees them and chooses.
    const choose = `${plural(line.undecided ?? 0, 'group of copies', 'groups of copies')} where the app can't tell which copy to keep. Pick one in each.`
    if (line.status === 'found' || line.status === 'partial') {
      const partial = line.status === 'partial' ? ' At least this much: part of the card was skipped.' : ''
      return {
        id,
        rank: RANK.duplicates,
        status: 'problem',
        title: TITLES.duplicates,
        sentence: `${plural(line.files, 'copy', 'copies')} of games found, about ${size} that could be given back.${partial} ${choose}`,
        count: line.undecided ?? 0,
        what: 'Choose which copy to keep in each group on the Games tab, Duplicates. Then Space Saver can set the others aside. It never suggests removing a copy that has a save.',
        link: null,
      }
    }
    return {
      id,
      rank: RANK.duplicates,
      status: 'problem',
      title: TITLES.duplicates,
      sentence: choose,
      count: line.undecided ?? 0,
      what: 'Choose which copy to keep in each group on the Games tab, Duplicates. Nothing is set aside until you do.',
      link: null,
    }
  }
  if (line.status === 'found' || line.status === 'partial') {
    const partial = line.status === 'partial' ? ' At least this much: part of the card was skipped.' : ''
    if (id === 'duplicates') {
      return {
        id,
        rank: RANK.duplicates,
        status: 'problem',
        title: TITLES.duplicates,
        sentence: `${plural(line.files, 'copy', 'copies')} of games found, about ${size} that could be given back.${partial}`,
        count: line.files,
        what: 'Keep one copy of each game in Space Saver. It never suggests removing a copy that has a save.',
        link: { toolId: 'space-saver', label: 'Space Saver' },
      }
    }
    return {
      id,
      rank: RANK['mac-leftovers'],
      status: 'problem',
      title: TITLES['mac-leftovers'],
      sentence: `${plural(line.files, 'Mac leftover file is', 'Mac leftover files are')} on the card, about ${size}. They are not games.${partial}`,
      count: line.files,
      what: 'Remove the Mac leftovers with the Mac leftovers tool. Only the files it lists are touched.',
      link: { toolId: 'mac-leftovers', label: 'Mac leftovers' },
    }
  }
  return null
}
