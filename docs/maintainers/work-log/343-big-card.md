# 343: Quick with a full 512 GB card

**What it does.** Makes a full test card (20,000 games, 60 consoles, 15,000 pictures, 2,000 saves) for timing and counting file calls. Makes the jobs that run by themselves when a card opens cheaper:
one scan is shared by two callers that start together, and the saves copy and the Mac leftovers check run in one queue,
one at a time, that pauses while the person's own work holds the computer and drops jobs when the card goes.

**Files.** `scripts/make-test-card.mjs` (+ `.d.mts`), `test/helpers/slow-disk/*` (test-only: a delay and count per file call,
loaded with NODE_OPTIONS in tests only), `src/main/test-card.ts` (test-only: `RK3326_STUDIO_TEST_CARD` lists a made card;
never in a packaged app), `src/main/background.ts` (queue), `src/main/scan-share.ts`, `src/main/index.ts` and `src/main/saves.ts`
(wiring only), `test/background-queue.test.ts`, `test/card-scan-calls.test.ts`.

**Decisions.** No change to what any job decides. Shared scans only join scans that overlap; a finished scan is never reused.

**Numbers** (one card of 22,000 files; "slow" = 3 ms per file call; seconds from launch)

| | responds | card shown | overview | games | worst freeze | file calls |
|---|---|---|---|---|---|---|
| before, fast | 0.6 | 0.9 | 2.7 | 5.0 | 0.56 s | not counted |
| after, fast | 0.5 | 0.8 | 1.6 | 3.7 | 0.59 s | not counted |
| before, slow | 1.3 | 1.7 | 7.1 | 13.9 | 1.00 s | 69,932 |
| after, slow | 0.8 | 1.1 | 5.4 | 10.7 / 11.5 | 0.66 s / 1.04 s | 47,501 / 47,715 |

**Done when**
- Window never freezes > 200 ms: **not met.** One freeze of 0.6–1.0 s, at the Games tab render. Not yet looked into.
- Overview ≤ 3 s and games ≤ 10 s on the slow card: **not met** (5.4 s, 10.7–11.5 s). Overview needs a size check per game
  file; cutting that means showing the overview before sizes are known, which changes what is shown. Owner's call.
- Pulling the card gives one calm message: **not tested** on a real card or in the app.

**Not done.** 10,000-game listing test (the counts test uses 600 games). Pausing on each click (it pauses when a copy,
change, tool, flash or handheld job holds the computer). The Mac leftovers sweep cannot stop midway, so it only waits its turn.

**Tests.** Queue: order by rank then arrival, pause, stop on card gone, dropped waiting jobs, one failure doesn't stop the next.
Counts: one scan makes about one call per game file; two scans together make one scan's calls. Breaking the rank sort and
the scan sharing each fail a test. Existing saves, card-kind, sweep, eject, sample and scan tests pass (131).

**Pull request text (not opened).** Test card, queue, shared scan. Tested: the tests above, fast and slow app runs.
Not tested: pulling the card, 10,000 games.

**If this breaks, look at** `src/main/background.ts` (`kick`, `dropBackgroundFor`) and `src/main/scan-share.ts` for
jobs that never run or results that are shared by mistake, and `cards:kinds` / `cards:scan` in `src/main/index.ts`.
