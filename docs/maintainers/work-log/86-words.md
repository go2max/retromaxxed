# 86: Words in five languages (base)

**What it does.** The app's words can be read in English, Español, Português (Brazil), Français or Deutsch. English
stays until the person chooses in Settings (Language). The computer's language is only offered there. Moved so far:
the sidebar, the section names, Settings (with updates and About) and the settings line beside Settings. The start
page and the card pages are still English.

**Files.** `src/core/i18n.ts` and `src/core/locales.ts` (the helper), `data/locales/*.json` (the words),
`data/locales/english-only.json` (kept English), `src/main/language.ts` (saved choice, sent before the page is drawn),
`src/preload/index.ts`, `src/renderer/src/i18n.tsx` (provider), `Settings.tsx`, `App.tsx` (sidebar only), `Tabs.tsx`,
`AppUpdateLine.tsx`, `ThemeChoice.tsx`, `help-level/HelpLevelControl.tsx`, `core/app-update.ts`, `core/settings-parts.ts`,
`scripts/check-locales.mjs` and `scripts/locale-rules.mjs`, `test/i18n.test.ts`, `test/locales.test.ts`.

**Decisions and why.**
- Locale files are read as text at start, so a broken file never stops the app.
- One key per whole sentence. Values by name. Plurals by `Intl.PluralRules`.
- Safety words (erasing, writing a card, "How much it does") stay English in every language, enforced by a list.
- A screen is translated as a whole or not at all, per language.
- Brazilian Portuguese (`pt-BR`) for Intl.

**Not done or not tested.** The start page, the card pages, core and main messages, handheld scripts and help pages are
still English. Other languages are not checked by a native speaker (Settings says so). Not tried on a real handheld.

**Tested.** `test/i18n.test.ts`, `test/locales.test.ts`, `test/sidebar-sections.test.ts`, `test/app-update*.test.ts`,
the house tests (card-writers, filling-in-fields, guide-names, help-coverage). Pressed in the running app in all five
languages (no raw keys, no page error); German pictures at 1080 and 640 px: nothing cut off.

**If this breaks, look at** `src/core/locales.ts` (which words are used), `src/main/language.ts` (saving the choice) and
`npm run check:locales`.
