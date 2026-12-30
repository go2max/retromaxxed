/**
 * How far a failed or stopped step left the card, and the sentence each page shows for it. Pure text and types: the
 * renderer imports it through core/new-cards, so nothing here may import a Node module.
 */

/**
 * `partly`: some of the card was written and it must be prepared again. `unknown`: the step can't say (for example the
 * helper died before it reported). `no`: nothing was written. Never shown as "nothing written" unless it is known.
 */
export type Touched = 'no' | 'partly' | 'unknown'

export function touchedSentence(touched: Touched): string {
  if (touched === 'no') return 'Nothing was written to the card.'
  if (touched === 'partly') return 'The card was partly written, so it must be prepared again before it is used.'
  return "We can't tell whether something was written. Treat the card as empty and start this step again."
}

/** From a helper's answer: `cardTouched` true or false, or null when there is no answer at all. */
export function touchedFromHelper(cardTouched: boolean | null | undefined): Touched {
  if (cardTouched === true) return 'partly'
  if (cardTouched === false) return 'no'
  return 'unknown'
}
