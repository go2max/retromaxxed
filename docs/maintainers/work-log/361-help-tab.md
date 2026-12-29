# 361: Help dictionary inside the app

**What it does.** A Help screen reachable from the side panel and from the first question, with no card and no
internet: search (typos, word parts, small words ignored), topics (How do I, Something is wrong, Words), an A to Z,
and one page per entry with "Open this page in the app" and "Back to Help". Help covers the card screen, so the card
under it stays as it was. Every page and tool shows "Help with this page" when an entry explains it.

**Files.**
- `data/help/start.json`: five example entries (format and examples only; the texts come from the text agent).
- `src/core/help.ts`: strict reader. Refuses a whole file on any wrong entry. Outside links only on the allow list.
- `src/core/help-search.ts`, `src/core/help-pages.ts`: search, topics, A to Z, page ids.
- `src/renderer/src/help/`: Help screen (`HelpTab.tsx`), word card and "Help with this page" (`HelpWord.tsx`), files read
  at build time (`entries.ts`), window events (`help-events.ts`), styles.
- `src/renderer/src/App.tsx`, `Report.tsx`, `tools/index.tsx`, `help-level/HelpLevelAsk.tsx`: hooks in.
- `src/main/help-outside.ts`, `src/main/index.ts`, `src/preload/index.ts`: opens an allowed outside link in the browser.
- `scripts/build-guide.mjs`: the Help entries become one guide page; `node scripts/build-guide.mjs --help` prints them.
- Tests: `test/help-reader.test.ts`, `test/help-search.test.ts`, `test/help-coverage.test.ts`.
- `docs/maintainers/help-texts.md`: the format.

**Decisions.**
- Help is an overlay in the main area, not a tab. The card screen stays mounted under it, so tabs and tools keep state.
- The search ignores small words ("my", "is") unless nothing else is typed. A typo is allowed in words of 3+ letters
  (one letter) and 8+ letters (two).
- The reader refuses the whole file, not single entries, so a half-read dictionary is never shown.
- Outside links are plain buttons that the main process opens, checked against the same allow list.

**Round 2.** Inline links `[[entry-id]]` in texts (the reader refuses unknown ids). `HelpWord` on first run (SD card),
Report (DTB), move copy step, check-up and the handheld problem list (BIOS). Search: small synonyms, a light stemmer,
a bonus for a multi-word name typed in full, question words lean to words or jobs. Problem messages moved
to `src/core/help-problems.ts` with their help ids; `test/help-problems.test.ts` lists the ones without one.
Tool ids moved to `help/tool-ids.ts` (a loop with HelpWord broke the app at start).

**Not done or not tested.**
- Error messages: `ProblemHelp` is wired to the "card could not be read" message only; the shared messages have ids in `help-problems.ts`.
- The 60 phrases (`test/fixtures/help-phrases.json`): 58 of 60 are in the top three. Not met: "where do I get games"
  and "power off without losing a save". Both are ranking ties; see the search test.
- "Every page and tool has an entry": the coverage test now fails when one is missing (it was met in round 2).
- Real run: keyboard only, five questions, HelpWord card on the first run; 1080 light and 640 dark screenshots taken.
- "Once per section" for word cards is not built: it depends on the texts.

**If this breaks, look at.** A blank Help screen with a red box: `src/renderer/src/help/entries.ts` (the reader's
problems are listed there). Escape not working: `HelpTab.tsx` (window listener, capture phase). Wrong pages opening:
`Report.tsx` (`studio:open-page` listener) and `tools/index.tsx` (`startTool`).
