# Set up my new cards: the guided page (#365)

## What it does
Guided set-up from an old card to two new cards, one step at a time. Each step can be stopped and resumed.

## Files
- `src/core/new-cards.ts`: the steps as a pure state machine (what a page shows, its one button, skips, restarts,
  card judgement by size and layout). The old card is never accepted as a new one.
- `src/main/new-cards.ts`: channels `newcards:view` and `newcards:event`, saved steps in the app data folder, the busy
  slot, the write gate before every write, the real copy and system write.
- `src/main/helper-job.ts`: job runner for the system write. Same lifecycle as `startFlash`; `src/core/flash` unchanged.
- `src/core/new-cards-compare.ts`: compare sentences and bars. `src/renderer/src/new-cards/`: the page.
- `data/help/new-cards.json`: one job entry, `tried: no`.
- Tests: `test/new-cards*.test.ts`, `test/helper-job.test.ts`; `test/card-writers.test.ts` lists the channels.

## Decisions
- ERASE is typed once per card in the running app. Stop, declined password or failed write on the same card goes on
  without asking again. A pulled card, another card or an app restart asks again.
- A card is found again at each use. Its identity is the first MB of the card. An unknown answer is a refusal.
- The copy goes to the chosen backup folder. The state file holds no card id and no ERASE consent.
- A damaged state file is reported, and the steps start again.

## Not done
- Games card: format and fill are not called. `writeGames` returns "not available", and the page says so.
- Compare: the speed test is not run from this flow, so the page says there are no results yet.
- Practice run (step 6), pictures at 1080 light and 640 dark, the guide page, the two help levels: not done.
- `layoutOf` is a first cut (two or more partitions = system). Use card-scan's detection.
- Nothing has run on a real card or handheld.

## Tested
`tsc --noEmit` and `npm run build` pass; related tests pass. Removing the old-card guard makes a test fail.

## Done when (no pull request)
- Made-up old card to two ready cards: not met (games card and practice run missing).
- Wrong, too small, swapped or pulled card never written: met on fakes.
- Nothing lost by stopping: met on fakes.
- Never-used-Terminal person with one reader: needs a person and cards (#305).

If this breaks, look at `nextState` and `judgeCard` in `src/core/new-cards.ts`, then `handle`, `finish` and
`makeRealWork` in `src/main/new-cards.ts`, then `runHelperJob` in `src/main/helper-job.ts`.
