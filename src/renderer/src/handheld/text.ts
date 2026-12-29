import type { GameProblemKind } from '../../../core/handheld-types'
import type { Busy } from '../../../preload/handheld-api'

/** Plain words for every outcome the handheld screens can show. Nothing here names a file path. */
export const BUSY_TEXT = 'Another change to this card is still running. Wait for it to finish, then try again.'
export const REMOVED_TEXT = 'The card was unplugged. Plug it back in, then try again.'
export const FAILED_TEXT = 'Something went wrong. Nothing on the card was changed.'
export const FAILED_CHANGE_TEXT = 'Something went wrong, so this was not done. Nothing on the card was changed.'
export const CHECK_FAILED_TEXT = "Couldn't finish the check. Nothing on the card was changed. Try again."

/** Short button labels for each kind of fix. The full explanation is shown in the confirmation. */
export const FIX_SHORT: Record<'set-aside' | 'switch-emulator' | 'fix-track-names' | 'move-to-folder', string> = {
  'set-aside': 'Set aside',
  'switch-emulator': 'Switch emulator',
  'fix-track-names': 'Fix track names',
  'move-to-folder': 'Move to the right folder'
}

export function isBusy(result: unknown): result is Busy {
  return typeof result === 'object' && result !== null && (result as { status?: unknown }).status === 'busy'
}

export const KIND_WORDS: Record<GameProblemKind, string> = {
  empty: 'The file is empty',
  'damaged-archive': 'The archive is damaged or cut short',
  'wrong-type': "The file isn't the type this folder expects",
  'wrong-folder': 'The game is probably in the wrong console folder',
  'missing-tracks': 'The disc sheet lists a track file that is missing',
  'missing-bios': 'A BIOS file this console needs is missing',
  unreadable: "The file couldn't be read",
  'did-not-start': 'The game dropped back to the menu when it was started'
}

/** "1 game", "3 games". */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`
}

const WHEN = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const DAY = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

/** A time in seconds since 1970, as a short date. */
export function whenSeconds(seconds: number | null): string {
  return seconds === null ? 'an unknown time' : WHEN.format(new Date(seconds * 1000))
}

export function daySeconds(seconds: number | null): string {
  return seconds === null ? 'an unknown day' : DAY.format(new Date(seconds * 1000))
}

/** A total of seconds in plain words, such as "3 h 5 min". Written here so the screen never imports the engine. */
export function durationWords(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  if (s < 60) return `${s} s`
  const minutes = Math.floor(s / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const restMinutes = minutes % 60
  if (hours < 24) return restMinutes > 0 ? `${hours} h ${restMinutes} min` : `${hours} h`
  const days = Math.floor(hours / 24)
  return `${days} d ${hours % 24} h`
}

/** True when this save would turn the clock choice on. The person must confirm a backup first. */
export function clockTurningOn(saved: { setClock: boolean } | null, draft: { setClock: boolean } | null): boolean {
  return saved !== null && draft !== null && !saved.setClock && draft.setClock
}

/** The warning and backup offer shown before a save that turns the clock on. */
export const CLOCK_WARNING_TEXT =
  'Some games use a real clock, so changing the time can change what they show or when events happen. Make a save backup first. Nothing has been changed yet.'

/** Asked when the save copies are turned off. Yes also removes the copies on the cards; no keeps them there. */
export const SAVE_COPIES_REMOVE_TEXT = 'Also delete the save copies on the cards? Yes deletes them. No keeps them where they are.'
