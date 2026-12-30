/** Plain words for the move flow. No React here, so the wording and the time estimate can be tested on their own. */
import type { FlashOutcome, FlashRefusal } from '../../../core/move-types'
import { formatSize } from '../format'
import { NOT_PERMITTED_TEXT } from '../../../core/flash/mac-access-words'

export const STEP_TITLES = [
  'Copy your games and saves to this computer',
  'Choose a system',
  'Download it',
  'Write it to the new card',
  'Choose your handheld',
  'Start it once in your handheld',
  'Bring your games and saves over'
] as const

export type StepWord = 'done' | 'skipped' | 'open' | 'not-yet'

export const STEP_WORDS: Record<StepWord, string> = {
  done: 'Done',
  skipped: 'Skipped for now',
  open: 'Open',
  'not-yet': 'Not yet'
}

/**
 * ArkOS and its successors (dArkOS, dArkOSRE and others) look alike from the parts of the card a computer can open
 * (issue #6), so this must not say that the card's own system is unmaintained: a dArkOS card is maintained.
 */
export const NOT_MAINTAINED =
  "If this card has the original ArkOS: it isn't maintained any more. You can move to a maintained system on a new card, and keep this one as it is. A card with dArkOS or another successor of ArkOS doesn't need this."

/**
 * What step 6 says about the charger. Projects disagree (one says to connect it, another to leave it out), so the
 * chosen system's own words are used when it has any. The general advice is only for a system that says nothing.
 */
export function chargerText(warnings: string[]): string {
  const own = warnings.filter((w) => /\bcharger\b/i.test(w))
  return own.length > 0 ? own.join(' ') : 'Unplug the charger.'
}

/** A sample of progress: when, and how far. */
export interface Sample {
  at: number
  done: number
  total: number
}

/**
 * Seconds left, from the rate over the samples. Null until there is enough to measure: at least two samples,
 * some progress, and no time going backwards.
 */
export function secondsLeft(samples: Sample[], now: number): number | null {
  if (samples.length < 2) return null
  const first = samples[0]!
  const last = samples[samples.length - 1]!
  const elapsed = last.at - first.at
  const moved = last.done - first.done
  if (elapsed <= 0 || moved <= 0 || last.total <= last.done) return null
  const rate = moved / elapsed
  // Samples older than the last minute say little about the time left now.
  if (now - last.at > 60_000) return null
  return Math.round((last.total - last.done) / rate / 1000)
}

export function timeLeftText(seconds: number | null): string {
  if (seconds === null) return 'Working out the time left…'
  if (seconds < 60) return 'Less than a minute left'
  const minutes = Math.round(seconds / 60)
  return minutes === 1 ? 'About 1 minute left' : `About ${minutes} minutes left`
}

export function percent(done: number, total: number): number {
  if (total <= 0) return 0
  return Math.max(0, Math.min(100, Math.round((done / total) * 100)))
}

export function stageText(stage: string): string {
  switch (stage) {
    case 'waiting-for-permission':
      return 'Waiting for permission'
    case 'preparing':
      return 'Getting the card ready'
    case 'writing':
      return 'Writing the card'
    case 'checking':
      return 'Checking the card against the image'
    case 'hashing':
      return 'Checking the file'
    case 'unpacking':
      return 'Unpacking the download'
    default:
      return 'Working'
  }
}

const REFUSAL_WORDS: Record<FlashRefusal, string> = {
  'not-allowed': "This app won't write to that card. Choose a different card, or check the card list for the reason.",
  'too-small': 'That card is too small for this system.',
  'image-on-card': 'The system image file is on that card. Choose a different card.',
  'is-source-card': 'That is your old card. It stays exactly as it is.',
  changed: 'The card changed while it was being checked. Look at the card list again.'
}

/** What happened to the card after a write, in plain words, and what to do next. */
export function flashOutcomeText(outcome: FlashOutcome): { title: string; body: string; next: string; tone: 'good' | 'bad' } {
  if (outcome.status === 'done' && !outcome.checked) {
    return {
      title: 'The new card is written. It is not checked.',
      body: 'You chose to skip the check, so nothing shows that the card matches the image. If the handheld does not start, write the card again and keep the check on.',
      next: 'Next: choose your handheld.',
      tone: 'bad'
    }
  }
  if (outcome.status === 'done') {
    return {
      title: 'The new card is written and checked.',
      body: `${outcome.bytes.toLocaleString()} bytes were read back and match the image. Nothing else was changed.`,
      next: 'Next: choose your handheld.',
      tone: 'good'
    }
  }
  if (outcome.status === 'refused') {
    return { title: 'The card was not written.', body: REFUSAL_WORDS[outcome.reason], next: 'Nothing was changed. Choose a card that is on the list as OK.', tone: 'bad' }
  }
  if (outcome.status === 'declined') {
    return { title: 'The card was not written.', body: 'Permission was not given. The card was not touched.', next: 'Try again when you are ready.', tone: 'bad' }
  }
  if (outcome.reason === 'cancelled') {
    return outcome.cardTouched
      ? {
          title: 'Writing was cancelled.',
          body: 'The card may be part-written, so it can no longer start the system.',
          next: 'Write it again, to this card, before you use it.',
          tone: 'bad'
        }
      : { title: 'Writing was cancelled.', body: 'It was stopped before the card changed.', next: 'Try again when you are ready.', tone: 'bad' }
  }
  if (outcome.reason === 'not-permitted') {
    return { title: 'The card was not written.', body: NOT_PERMITTED_TEXT, next: 'The button below opens the setting.', tone: 'bad' }
  }
  if (outcome.reason === 'card-removed') {
    return {
      title: 'The card was taken out during the write.',
      body: 'It may be part-written, and it was not verified. Plug it back in.',
      next: 'Write it again, to this card, before you use it.',
      tone: 'bad'
    }
  }
  if (outcome.reason === 'did-not-match') {
    return {
      title: 'The card did not match the image after writing.',
      body: 'It may be part-written.',
      next: 'Write it again, to this card, before you use it.',
      tone: 'bad'
    }
  }
  return outcome.cardTouched
    ? { title: 'The write stopped part-way.', body: 'The card may be part-written.', next: 'Write it again, to this card, before you use it.', tone: 'bad' }
    : { title: 'The write stopped before the card changed.', body: 'Nothing was written.', next: 'Try again when you are ready.', tone: 'bad' }
}

/** A line of "Check this computer", in plain words. */
export function checkWord(state: 'fine' | 'attention' | 'unknown' | 'looking'): string {
  switch (state) {
    case 'fine':
      return 'Fine'
    case 'looking':
      return 'Looking…'
    case 'attention':
      return 'Needs attention'
    default:
      return "Couldn't tell"
  }
}

/** Why the app didn't start the write: the gate reasons from the main process. */
export function blockedText(why: string): string {
  switch (why) {
    case 'battery':
      return 'This computer is on battery. Plug it in before a card is written, or choose Write anyway.'
    case 'setting-off':
      return 'Card writing is off. Tick the box above to turn it on, then try again.'
    case 'wrong-word':
      return 'Type ERASE exactly, in capitals, to continue.'
    case 'no-practice':
      return 'Run the practice first, for this card and this image.'
    case 'busy':
      return 'Something else is using the card work. Wait for it to finish.'
    case 'card-file-list':
      return "This card's file list is damaged, so nothing was written. Back up this card first."
    case 'no-card':
      return 'That card is no longer there. Look at the card list again.'
    case 'hash-mismatch':
      return 'This file does not match the hash you checked it against, so it can\'t be written. Download it again, then check it.'
    case 'not-checked':
      return 'This file has not been checked. Tick the box on the download step to go on without a check.'
    case 'image-changed':
      return 'The file has changed since it was checked, so it can\'t be written. Choose it again so it can be checked.'
    case 'other-chip':
      return "Writing is blocked. The handheld's own card is for a different chip, not RK3326 or PX30, so a new system won't run on this handheld. Nothing was changed."
    case 'unknown-chip':
      return "Tick the box about the unknown chip first. We couldn't tell which chip the handheld has. Nothing was changed."
    default:
      return 'The write could not start. Nothing was changed.'
  }
}

export function imageReasonText(reason: string): string {
  switch (reason) {
    case 'not-an-image':
      return "That isn't a system image this app can read. Choose the image, or its archive (.img, .img.xz, .gz, .zip or .7z)."
    case 'damaged':
      return 'The image looks damaged. Download it again.'
    case 'missing-part':
      return 'The archive is missing a part. Download all of its parts.'
    case 'too-little-space':
      return 'There is not enough free space on this computer to unpack the image.'
    case 'cancelled':
      return 'The check was stopped. Nothing was kept.'
    default:
      return "The image couldn't be checked. Nothing was changed."
  }
}

export function toolText(): string {
  return 'The 7-Zip helper that opens archives is missing or blocked, so this archive can\'t be opened. A plain .img file still works.'
}

export function copyOutcomeText(outcome: { status: 'done'; copied: number; skipped: number; bytes: number; problems: string[] } | { status: 'failed'; reason: string; copied: number }): { title: string; body: string; tone: 'good' | 'bad' } {
  if (outcome.status === 'done') {
    const left = outcome.skipped ? ` ${outcome.skipped.toLocaleString()} were already there and were left alone.` : ''
    return {
      title: 'Copied.',
      body: `${outcome.copied.toLocaleString()} files (${formatSize(outcome.bytes)}) are on this computer.${left}`,
      tone: 'good'
    }
  }
  switch (outcome.reason) {
    case 'full':
      return { title: 'The folder is full.', body: 'Choose another folder, then carry on. Files already copied are kept.', tone: 'bad' }
    case 'removed':
      return { title: 'The card was taken out.', body: 'Plug it back in, then carry on. Files already copied are kept.', tone: 'bad' }
    case 'cancelled':
      return { title: 'Paused.', body: "Carry on when you're ready. Files already copied are kept, and nothing is copied twice.", tone: 'bad' }
    case 'not-allowed':
      return { title: "This folder can't be used.", body: 'Choose a folder on your computer that is not on a card.', tone: 'bad' }
    default:
      return { title: 'The copy stopped.', body: 'Carry on to try again. Files already copied are kept.', tone: 'bad' }
  }
}

export function readyText(state: string): string {
  switch (state) {
    case 'ready':
      return 'The new card is ready for games.'
    case 'not-started-yet':
      return 'The handheld has not finished its first start yet. Start it, wait up to 10 minutes, shut it down from its menu, then plug the card in again.'
    case 'not-a-new-system':
      return "This card doesn't look like a new start-up card for the system you chose. Check step 4."
    case 'is-old-card':
      return 'This is your old card. Nothing is copied to it. Take the old card out and plug in the new card.'
    default:
      return "The new card couldn't be checked. Plug it in and try again."
  }
}

/** The partitions of a card in one line: labels, or "No labels" when there are none. */
export function partitionLine(partitions: { label: string | null; size: number | null }[]): string {
  if (partitions.length === 0) return 'No partitions found'
  return partitions.map((p) => `${p.label ?? 'No name'} (${formatSize(p.size)})`).join(', ')
}

/** "BOOT: 3 files" style, one part at a time, for the card list. */
export function partitionFilesText(label: string | null, files: number | null): string {
  const name = label ?? 'No name'
  if (files === null) return `${name}: can't be opened by this computer`
  return `${name}: ${files === 1 ? '1 file' : `${files.toLocaleString()} files`} at the top level`
}

export function filesLine(files: number | null): string {
  if (files === null) return "Can't be opened by this computer"
  if (files === 0) return 'No files at the top level'
  return files === 1 ? '1 file at the top level' : `${files.toLocaleString()} files at the top level`
}


/** Plain words for what differs between two handheld folders. */
const KIND_WORDS: Record<string, string> = {
  'name-only': 'the name',
  battery: 'the battery reading',
  lights: 'the lights',
  controls: 'the buttons and joystick',
  sound: 'the sound',
  storage: 'the storage',
  'screen-timing': 'the screen timing',
  other: 'some other details'
}

/** "These work the same apart from the battery reading". Never a recommendation. */
export function differenceWords(kinds: string[]): string {
  if (kinds.length === 0) return 'These files match each other.'
  const parts = kinds.map((k) => KIND_WORDS[k] ?? 'some other details')
  const list = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
  return `These work the same apart from ${list}.`
}


/* Step 7: where the games go */

export const GAMES_QUESTION = 'Where should your games go?'
export const GAMES_QUESTION_HELP = 'A second card holds only games and saves. The system card can hold them too.'
export const GAMES_CHOICE_SAME = 'On the new system card'
export const GAMES_CHOICE_SAME_HELP = 'Games and saves go on the card that holds the system.'
/** The one statement above the choice: what fits this system's cards, from games-card-plan.ts. */
export const gamesFitWords = (plan: { cards: 'two'; suggestedName: string } | { cards: 'ask' }): string =>
  plan.cards === 'two'
    ? `This system runs with two cards, so the games fit best on a second card. The suggested name for it is ${plan.suggestedName}.`
    : "This system doesn't say how many cards it needs. The games can stay on the system card, or go on a second card."
export const GAMES_CHOICE_SEPARATE = 'On a second card, just for games'
export const GAMES_CHOICE_SEPARATE_HELP = 'Games and saves go on their own card. The system card stays on its own.'
export const GAMES_PICK_LINE = 'Put the games card in the reader. If your computer has only one reader, take the other card out first.'
export const GAMES_PICK_NONE = 'No card is plugged in.'
/** The two lines that follow a copy to a second card. The menu names are the dArkOSRE ones. */
export const TWO_CARDS_NEXT = [
  'Put both cards in the handheld: the system card in the first slot, the games card in the second.',
  'Then open Options, Advanced and choose "Switch to SD2 for Roms".'
] as const
export const MENU_NAMES_NOTE = 'The menu names come from dArkOSRE and may differ on another system.'
