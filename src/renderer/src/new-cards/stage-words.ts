/** What a running step is doing, in plain words. Shared by the single flow's page and the two-card page. */
export const STAGE_WORDS: Record<string, string> = {
  reading: 'Copying the old card',
  checking: 'Checking the copy',
  writing: 'Copying the system',
  erasing: 'Preparing the card',
  'reading-back': 'Reading everything back',
  look: 'Copying the look of the menu',
  ejecting: 'Ejecting the card'
}
