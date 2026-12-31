# Languages: how the words are chosen and kept

This is the maintainers' note for issue #86 (several languages). It records what was counted, how the words are kept,
and what is still English. The guide for people who translate is in `docs/translating.md`.

## What was counted (29–31 December 2026)

Counted with a rough script that looks for patterns (text between tags, attribute words, quoted sentences). It is not
an exact count: pieces can count twice, and some quoted words are code. Treat the numbers as "about".

| Where the words are made | About how many | Notes |
| --- | --- | --- |
| The window (`src/renderer/src`, 149 files) | 2,250 text pieces between tags, 225 words in attributes (`aria-label`, `title`) | Most screens. Plus about 1,700 quoted sentences, some of them shown on screen. |
| Core and main process (`src/core`, `src/main`, 457 files) | about 3,400 quoted sentences | Messages the window shows, reasons for refusals, the notes kept in History. Not sorted by screen yet. |
| Handheld scripts (`handheld/`, 15 files) | about 390 lines that print or show text | Shown on the handheld, not in the window. Not in this change. |
| Help pages (`data/help`, 27 files) | 285 entries | Read by the app and by the web guide. Not in this change. |
| Sentences built from parts | several hundred (template text with values, joined pieces) | Not counted one by one. Each one must become one key with `{name}` values. |

Built from parts is the hard part: a sentence such as `Version ${a} is ready. It installs when ${b}` must become one
key with named values, never two keys joined in code.

## Moved in this change

- The sidebar (the brand line, Start, Cards and their messages, No card needed, Set up new cards, My cards, Backups
  on this computer, Help, Settings), and the settings line beside Settings.
- The page names of the card's sections (Overview, Games, Saves, Handheld, Play, Backup, History, Logs, Tools, Hardware).
- Settings: the title and intro, the new Language part, Colours and looks (the labels and the five look descriptions),
  Updates (the whole update line, its errors and the sentence about the last check), About.

Count: 116 distinct texts moved. 6 stay English in every language (see below), so 110 are translated into each of the
four other languages. Plural forms count once.

## Still English

- **Start page** (the intro, Set up new cards, My cards, the sample card). Not moved yet. It is one screen, so it moves
  as one piece, in a later change.
- **Everything else in the window**: the card pages (Games, Saves, Handheld, Backup, History, Logs, Tools, Hardware,
  the move and format flows, Help), the card lines in the sidebar, the page for backups on this computer.
- **Core and main messages**, the handheld scripts, the help pages.
- **Kept English on purpose** (`data/locales/english-only.json`): the words about erasing or writing a card, and the
  "How much it does" choice. Their keys must not be in the other four files; the test enforces it:
  `language.unchecked`, `language.suggest`, `language.use`, `about.safe`, `settings.partHowMuch`, `settings.howMuchLabel`.
  Safe files is a feature name and is kept in English in every language.
- **Look names** (Olive Dot, Plum Dusk, Sun Plastic, Night Blue, High Contrast) are names, so they are not translated.
  Their descriptions are.
- **The failure line from the main process** (the `reason` text of a failed update) is still English; it is written in
  the main process, not yet moved.

## The way chosen

1. **One small helper, no new package** (`src/core/i18n.ts`, `src/core/locales.ts`). `t(key, values)` fills in `{name}`
   values, picks plural forms with `Intl.PluralRules`, and formats numbers, sizes and dates with `Intl`.
2. **Locale files** `data/locales/en.json`, `es.json`, `pt.json`, `fr.json`, `de.json`: flat keys such as
   `update.checkedMinutes.one`. Each file is read as text and parsed when the app starts, so a broken file loses only its
   own words; the app still starts, and the rest shows English.
3. **English is the source and the fallback.** A key missing in a language shows the English text. A key missing in English
   shows the key itself, which the check script stops from shipping.
4. **One key per whole sentence.** Values go in by name. Pieces are not joined in code, because word order differs.
5. **The language is the person's choice.** The computer's language is only a suggestion in Settings ("Your computer
   is set to Español. You can switch to it."). English stays until the person picks one. The choice is saved in the app's
   data folder (`language.json`), like the colour choice.
6. **Main and window read the same words.** The main process loads the files and sends them to the window before the
   page is drawn (`language:initial` in `src/preload/index.ts`), so the first words are right. The window's `LanguageProvider`
   (`src/renderer/src/i18n.tsx`) switches at once when the person chooses.
7. **Every language but English is marked** in Settings: "Not checked by a native speaker yet". It stays until someone
   who reads that language has checked the file.
8. **A screen is all or nothing.** The part of a key before the first dot is the screen (`update.*`, `settings.*`). A
   language either translates all of a screen or none of it, so a sentence is never mixed.
9. **Checks** (`scripts/check-locales.mjs`, rules in `scripts/locale-rules.mjs`, tests in `test/locales.test.ts`,
   `test/i18n.test.ts`): missing, unused and broken keys; a lost or extra `{placeholder}`; a text much longer than
   English (more than twice the English length plus 15 characters); plurals with `.one` and `.other`; whole screens only;
   the English-only list; and loose English written into a moved screen.

## Decisions and why

- **Runtime files, not imports.** A broken JSON file must not stop the app. The files are bundled as text with
  `import.meta.glob(..., { query: '?raw' })`, as the help pages are.
- **No new package.** Intl is part of the Electron runtime, and the helper is about 150 lines.
- **Portuguese is written for Brazil** (`pt-BR` for Intl), the larger market. A European Portuguese file can be added as
  `pt-PT` later; it would need its own file name in the language list.
- **Safety words stay English until checked.** A wrong word about erasing or writing a card is worse than English.
- **The check is in the test suite** so a broken file fails before a release, not on someone's computer.

## If this breaks, look at

- A word shows as its key (for example `nav.start`): the key is missing from `en.json`, or the screen that uses it was
  not built with `t()`. Run `node scripts/check-locales.mjs`.
- The language choice does not stick after a restart: `language:set` in `src/main/language.ts` (the save), and
  `applySavedLanguage` in `src/main/index.ts`, which must run before the window is made.
- A German or French text is cut off: shorten the English key first (the check flags long texts), then the translation.
- The Language part is missing from Settings: `LanguagePart` in `src/renderer/src/Settings.tsx`.
