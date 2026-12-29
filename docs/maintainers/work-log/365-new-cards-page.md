# Set up my new cards: the guided page (#365)

## What it does
One guided way from an old card to two new cards: copy the old card, write the system card, write the games card,
put the cards into the handheld, compare the speeds. One step at a time, each one stoppable and resumable, also
after the app was closed.

## Files
- `src/core/new-cards.ts`: the steps as a pure state machine. What each page shows, the one main button, what may be
  skipped, what happens after a restart. Card judgement by size and layout. The old card is never accepted as new.
- `src/main/new-cards.ts`: channels `newcards:view` and `newcards:event`, saved steps in the app data folder, one busy
  slot, the write gate before every write, the real copy and system write (through the composed job).
- `src/main/helper-job.ts`: the job runner the system write uses. Same lifecycle as `startFlash`, without changing
  `src/core/flash`.
- `src/core/new-cards-compare.ts`: the compare step's sentences and bars, from `speed-results.ts`.
- `src/renderer/src/new-cards/`: the page (`NewCardsPage.tsx`, `new-cards.css`). `SetUp.tsx` opens it first.
- `data/help/new-cards.json`: one job entry, `tried: no`.
- Tests: `new-cards.test.ts`, `new-cards-main.test.ts`, `new-cards-compare.test.ts`, `helper-job.test.ts`;
  `card-writers.test.ts` lists the two new channels.

## Decisions
- ERASE is typed once per card in the running app. A stop, a declined password or a failed write on the same card
  goes on without asking again. A pulled card, another card, an app restart: ERASE is asked again.
- A card is found again each time it is used. Its identity is the first MB of the card (same bytes = same card).
  An unknown answer is a refusal ("couldn't tell"), never a guess.
- The copy goes to the backup folder the person chose. Without one, the page asks for it first.
- The state file holds no card id and no ERASE consent. A damaged state file is reported, and the steps start again.
- The games card reports "not available" until its format and fill are wired. Nothing is claimed as written.

## Not done
- Games card: format and fill are not called from this flow. `makeRealWork().writeGames` returns not-available.
- Compare: the speed test is not run from this flow. `compare` is null, and the page says there are no results yet.
- Practice run (step 6): no made-up cards, so the flow has not been walked through the real app under xvfb.
- Pictures of every step at 1080 light and 640 dark: not taken.
- Guide page and the two help levels: not written.
- The layout check in `layoutOf` is a first cut (two or more partitions = system). Use card-scan's detection.
- Nothing has run on a real card or handheld.

## Tested
`tsc --noEmit`, `npm run build`, and the related tests (state machine, main flow with fakes, job runner, compare,
card-writers, set-up, help reader and coverage): all green. A mutation (old-card guard removed) makes a test fail.

## PR text (no pull request was opened)
| Done when | Status |
|---|---|
| A made-up old card becomes two ready cards on test images | Not met: games card not wired; practice run not built |
| A wrong, too small, swapped or pulled card never gets written | Met on fakes: `new-cards.test.ts`, `new-cards-main.test.ts` |
| Nothing is lost by stopping in any step | Met on fakes: stop and restart tests |
| A person who has never used Terminal gets through with one reader | Needs a real person and cards (#305) |

If this breaks, look at `src/core/new-cards.ts` (`nextState`, `judgeCard`), then `src/main/new-cards.ts` (`handle`,
`finish`, `makeRealWork`), then `src/main/helper-job.ts` (`runHelperJob`).
