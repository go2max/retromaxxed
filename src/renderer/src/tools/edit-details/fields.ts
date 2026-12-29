/* Checks on the choices typed on the screen. Pure functions, so tests can run them without drawing the screen. */

export type TextChoice = 'leave' | 'set' | 'clear'
export interface TextPick {
  choice: TextChoice
  value: string
}

/** What to do with a yes or no detail. Clear means no. */
export type FlagChoice = 'leave' | 'set' | 'clear'

export interface Fields {
  genre: TextPick
  players: TextPick
  year: TextPick
  rating: TextPick
  favourite: FlagChoice
  hidden: FlagChoice
  tidy: boolean
}

/** A problem with a typed value, or null. Only checked when the choice is "set". */
export function validateFields(fields: Fields): string | null {
  const genre = fields.genre
  if (genre.choice === 'set' && genre.value.trim() === '') return 'Type a genre, or choose clear.'
  if (genre.choice === 'set' && genre.value.trim().length > 100) return 'Genre can be at most 100 characters.'
  const players = fields.players
  if (players.choice === 'set' && !/^\d{1,2}$/.test(players.value.trim())) return 'Players must be a whole number from 1 to 99.'
  if (players.choice === 'set' && Number(players.value) < 1) return 'Players must be a whole number from 1 to 99.'
  const year = fields.year
  if (year.choice === 'set' && !/^\d{4}$/.test(year.value.trim())) return 'Year must be four digits, such as 1995.'
  const rating = fields.rating
  if (rating.choice === 'set' && !isStars(rating.value)) {
    return 'Rating must be from 0 to 5 stars, such as 3.5. Values outside that are not saved.'
  }
  return null
}

/** Stars from 0 to 5 with at most two decimals, such as 4 or 3.25. */
export function isStars(text: string): boolean {
  const t = text.trim()
  return /^\d{1,2}(\.\d{1,2})?$/.test(t) && Number(t) <= 5
}

/** The text shown before leaving the screen with choices that would be dropped. */
export const LEAVE_TEXT = 'Leave without applying? Your choices and preview will be dropped.'

/** A text choice counts only when it does something: "clear", or "set" with some text typed. */
function textChosen(pick: TextPick): boolean {
  return pick.choice === 'clear' || (pick.choice === 'set' && pick.value.trim() !== '')
}

/** True when leaving would drop a choice. Nothing typed or ticked means nothing to ask about. */
export function hasFields(fields: Fields): boolean {
  return (
    textChosen(fields.genre) ||
    textChosen(fields.players) ||
    textChosen(fields.year) ||
    textChosen(fields.rating) ||
    fields.favourite !== 'leave' ||
    fields.hidden !== 'leave' ||
    fields.tidy
  )
}
