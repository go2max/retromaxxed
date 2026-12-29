# 365 · The way in to "Set up my new cards"

**What it does.** The start page now leads with three plain choices: **New cards for my handheld** (Set up my new cards, with a quiet "Try it with practice cards first"), **Only a new card for games**, and **Put another system on a card** (the older way, hidden until opened). The guided steps are on (`NEW_CARDS_WRITES_ENABLED = true`). A system card's page has "Make new cards from this one", which opens the steps with that card as the old card. Steps saved part way are offered as "Go on with my new cards" or "Start over" (asks once; keeps the copy of the old card; touches no card). Step 1 shows where the copy goes, how much room it needs and how much is free, and "Choose another place".

**Files.** `src/core/new-cards.ts` (switch, room result, `startedBefore`, Go-on/Start-over rules, card asked for after a restart), `src/main/new-cards.ts` (room check before the copy, `start-over`, `recheck-room`, `status()`, `newcards:status`), `src/preload/index.ts`, `src/renderer/src/setup/SetUp.tsx` (the start), `src/renderer/src/App.tsx` (Welcome, preset card), `src/renderer/src/Report.tsx` (the button), `src/renderer/src/new-cards/NewCardsPage.tsx` (honest line, needs, place), `data/help/new-cards.json`, `data/help/words-d.json`, `docs/guide/set-up-new-cards.md`, `docs/maintainers/filling-in.md`.

**Decisions.**
- The window still sends ids and choices only. The place is shown by name and free room; no path reaches the window.
- The room is checked when the old card is judged, not only at Copy, so a short place is said before the copy starts.
- Start over keeps only the copy of the old card (as "finish" already did); the card in the reader is never touched.
- After a restart a stopped step with no card shows the card list again. Before, "Go on" did nothing and no list was shown: a dead end.
- The older way's card pick button was renamed "Choose the handheld's card" (its old name no longer matches a screen).
- Tests with the switch off pass `writesEnabled: false` explicitly.

**Not done.**
- One new card only (finishing after the system card, games fitting on it). Not simple with what exists: the page says two new cards are needed.
- After an eject fails and the app is restarted, the page asks for a card, but the card is then refused as "may be a system card". Not fixed here.
- The "Make new cards from this one" button is not shown for the sample card (a sample is not a real drive).

**Tested.** `test/new-cards-way-in.test.ts` (new), `new-cards-main` and `new-cards-real-work` (switch-off tests now pass `writesEnabled: false`); the related set (new-cards*, whole-chain, set-up*, help*, guide*, keyboard-access, card-hold) is green; tsc and build green. Real app under xvfb (`work/365/way-in.mjs`): start page, each entry, back, practice, half-way, restart, start over, keyboard only; 1080 light, 640 dark, 360. Pictures in `work/365/shots5/`.

**Not tested.** A real card through the guided steps (needs a person and a card; the steps are tested with fake work). The "Make new cards from this one" button on a real system card page. The one-card path.

**Done when (issue 365, the way-in part).**
| Line | State |
|---|---|
| Start page: three entries, main green "Set up my new cards", quiet practice link, all usable with no card | met (walk) |
| Half-way state: "Go on with my new cards" and "Start over" | met (walk, state test) |
| System card page: "Make new cards from this one" | met in code; not walked (needs a real card) |
| Step 1 shows place, room, and choice of another place; too little room said first | met (walk shows place; room tests) |
| One honest line in the real way | met (walk) |
| Only one new card | not met: the page says two cards are needed |
| Real-card copy, writes, all tests on real cards | needs a real handheld (checklist #305) |

**If this breaks, look at.** `pageFor` in `src/core/new-cards.ts` (`needsCard`, `noCardYet`, the Start buttons); `createNewCards` in `src/main/new-cards.ts` (`roomFor`, `start-over`, `recheck-room`); `SetUp.tsx` for the start choices; `NewCardsPage.tsx` for the place block.
