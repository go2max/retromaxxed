# 384: Play time in the Play tab, and "did you like it?"

**What it does.** The Play tab now says when a card's play records can't be read, instead of "nothing recorded" or 0 minutes. It says when the handheld's clock was wrong, and then shows no days for those plays. It has a "Played most recently" board. After a game is played for the first time, one quiet line asks: keep it, set it aside, move it, or close. Set aside opens the existing set-aside preview. Nothing is moved by the question itself.

**Files.**
- `src/core/play-questions.ts`: new. Which game to ask about, the answers file, the switch.
- `src/core/play.ts`: `unreadable` and `wrongClock` flags, days gated on the clock, the new board.
- `src/core/handheld-types.ts`: `PlayReport` gets `clock` and `unreadable`.
- `src/main/handheld.ts`: `plays:question`, `plays:answer`, `plays:questions-switch`.
- `src/preload/handheld-api.ts`: `PlayQuestion` type and three window calls.
- `src/renderer/src/handheld/usePlay.ts`, `PlayTab.tsx`, `src/renderer/src/useChanges.ts` (`previewGames`), `Report.tsx`.
- Tests: `test/play-questions.test.ts`, `test/play-tab-screen.test.ts`, additions in `test/play.test.ts`, and two new channels in `test/card-writers.test.ts`.

**Decisions and why.**
- Answers are kept in `play-questions.json` in the app's data folder, never on the card. One file, with a per-card list of games already asked about, keyed by the card's fingerprint (the same one the clock question uses).
- The first look at a card marks every game already there as seen and asks about none. Otherwise an old card would ask about its whole library.
- One question at a time, for the most recently played unseen game. Every answer, including close, counts as asked, so a game never comes twice.
- A damaged answers file is renamed with a dated name and never deleted. The card then counts as seen from that point, so answers lost in the damage are not asked again, but games played in that gap are not asked about either.
- Days are hidden when any play record had a clearly wrong time. The sentence says so.
- The new-game and "Played most recently" text is shown only for games the card has played. Answers are checked against the card's played games before they are stored.

**Not done or not tested.**
- "Put it in a collection" (the old "Move it") opens Collections with the game picked. Nothing is saved until the person saves there. Only the Collections tool takes a game; no tool moves a game to another console folder, so no move button exists.
- Days need both: no record with a wrong time, and the handheld's own report (app on the card, clock set, zone agreed, via `clockAsk` in `clock-match.ts`). Otherwise the boards say "day not known" and a sentence says why.
- "Not recorded" lists library games with no play line (first 20, then "Show all"). With no app on the card, the reason says so.
- Looked at in the real app on the sample card (made-up records, light 1080, dark 640) with `work/384/shots-play.mjs`. The sample's helper file was written by hand, to fake the handheld's report. No real card was touched.
- The IPC handlers and the Collections hand-over are not unit-tested (they need Electron). The logic they call is.

**If this breaks, look at.**
- Question never appears: `nextQuestion` in `src/core/play-questions.ts`, and whether the card has a fingerprint (`fingerprintOf`).
- Days shown when the clock was wrong: the `clockTrusted` line in `playReport` (`src/core/play.ts`).
- "Couldn't read" shown for a good card: the `unreadable` flags in `readPlays`.
- A wrong-clock or damaged-file test fails: break-once check done by hand (forced `clockTrusted = true`; the wrong-clock test failed).
