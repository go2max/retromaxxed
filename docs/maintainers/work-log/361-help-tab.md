# 361: Help dictionary inside the app

**What it does.** A Help screen from the side panel and from the first question, with no card and no internet:
search, topics (How do I, Something is wrong, Words), an A to Z, and a page per entry with "Open this page in the
app" and "Back to Help". The card screen under Help stays as it was. Every page and tool has "Help with this page".
Word cards (`HelpWord`) on the first run, Report, move copy step, check-up, handheld list, saves, Set up. Entry texts
can link other entries with `[[entry-id]]`; the reader refuses an unknown id. Tool messages busy, stopped and failed
have entries, and every tool page shows a line that links to them.

**Files.**
- `data/help/*.json`: the texts (by another agent) and `start.json`, `problems-tools.json`.
- `src/core/help.ts`: strict reader; outside links only on the allow list; inline link check.
- `src/core/help-search.ts`, `help-pages.ts`, `help-problems.ts`: search, page ids, shared messages with help ids.
- `src/renderer/src/help/`: `HelpTab.tsx`, `HelpWord.tsx`, `entries.ts`, `tool-ids.ts`, `help-events.ts`, `help.css`.
- Hooks: `App.tsx`, `Report.tsx`, `tools/index.tsx`, `Saves.tsx`, `SetUp.tsx`, `HandheldTab.tsx`, and others.
- `src/main/help-outside.ts`, `index.ts`, `preload/index.ts`: outside links open in the browser.
- `scripts/build-guide.mjs`: Help is one guide page; `--help` prints the entries.
- Tests: `test/help-*.test.ts`.

**Decisions.**
- Help is an overlay; the card screen stays mounted under it.
- Search: small words ignored, one typo in words of 3+ letters, swapped letters count as one, "gmes" matches "games"
  by its consonants, shorthand (4, wont) mapped, a few synonyms (lost, gone), a bonus for a full name typed.
- The tool list is read in `tool-ids.ts`: a loop with HelpWord broke the app at start.

**Not done or not tested.**
- "Set up my handheld" and "Make a games card" have no word card: the text is a heading or a button.
- A word card on each screen is once per screen (test); "once per section" is not built.
- Tools' own messages still show plain text; only the shared messages have help ids.

**If this breaks, look at.** A red box on Help: `help/entries.ts` lists the reader's problems. Escape: `HelpTab.tsx`.
Wrong page opened: `Report.tsx` (`studio:open-page`) and `tools/index.tsx` (`startTool`).
