# 343: Quick with a full 512 GB card

**What it does.** Makes a full test card (20,000 games, 60 consoles, 15,000 pictures, 2,000 saves) for timing and counting file calls.
One scan is shared by two callers that start together. The saves copy and the Mac-leftovers check run in one queue, one at a time,
that pauses while the person's own work holds the computer and drops jobs when the card goes. The Games tab draws rows only for open consoles,
matches once without sorting for counts, and reuses one collator for natural sort.

**Files.** `scripts/make-test-card.mjs` (+ `.d.mts`), `test/helpers/slow-disk/*` (test-only loader: a delay and count per file call),
`src/main/test-card.ts` (test-only, `RK3326_STUDIO_TEST_CARD`, never packaged), `src/main/background.ts`, `src/main/scan-share.ts`,
`src/core/search.ts` (`matchGames`, shared collator), `src/renderer/src/Games.tsx`, wiring in `src/main/index.ts` and `src/main/saves.ts`.

**Numbers** (20,000 game card; "slow" = 3 ms per file call; seconds from launch)

| | card shown | overview | games list | worst freeze | file calls |
|---|---|---|---|---|---|
| before, fast | 0.9 | 2.7 | 5.0 | 0.56 s | - |
| after 1 (queue, shared scan), fast | 0.8 | 1.6 | 3.7 | 0.59 s | - |
| after 2 (search, Games rows), fast | 1.0 | 2.0 | 4.6 | 0.32–0.46 s | - |
| before, slow | 1.7 | 7.1 | 13.9 | 1.00 s | 69,932 |
| after 2, slow | 1.6 | 5.5 | 10.6 | 0.45 s | 47,482 |

Games freeze profile (before): sorting with a new collator per compare 365 ms; full search run twice; all 3,000 rows of closed consoles drawn hidden.

**Done when**
- Window never freezes > 200 ms: **not met.** 0.3–0.5 s at the Games list, now mostly native layout of 60 headings (not JS, which is about 0.25 s in a 1 s window). Not verified on a real GPU.
- Overview ≤ 3 s and games ≤ 10 s on the slow card: **not met** (5.5 s, 10.6 s). The overview waits on one size check per file (about 22k calls). Item 1 (sizes in a second pass) is not done.
- Pull the card during each job: **not tested.**

**Not done.** Overview in two passes (names first, sizes later). Windowed list (not needed for the freeze as measured). Pull-the-card tests. 10,000-game listing test (the counts test uses 600 games).

**Tests.** Queue order, pause, stop on card gone, dropped waiting jobs, one failure doesn't stop the next. Scan-call counts. `matchGames` equals `searchGames` for counts and ids. 396 tests across search, games, scan and save suites pass.

**If this breaks, look at** `src/main/background.ts`, `src/main/scan-share.ts`, `matchGames` in `src/core/search.ts`, and the `open &&` block in `src/renderer/src/Games.tsx`.
