// Browser-safe: the screen imports these, so this file imports nothing.

/** The fixed list of reasons. Each has plain words the person sees. */
export const WHY_CHOICES = ['bad-file', 'wrong-emulator', 'bios', 'setting', 'patch', 'copy-protection'] as const
export type WhyChoice = (typeof WHY_CHOICES)[number]

export const WHY_WORDS: Record<WhyChoice, string> = {
  'bad-file': 'The game file is damaged or a bad copy.',
  'wrong-emulator': 'The game needs another emulator.',
  bios: 'A BIOS file is missing or wrong.',
  setting: 'The game needs a setting changed.',
  patch: 'A small change to the game file is needed.',
  'copy-protection': 'The game noticed it was a copy or was changed.'
}

/** The reason that copy protection can't be saved as a fix. Shown in place of saving. */
export const COPY_PROTECTION_REFUSAL =
  'Some games stop on purpose when they notice a copy or a change. That cannot be saved as a fix. Use a clean copy of your own cartridge.'

