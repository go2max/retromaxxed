# 343: Quick with a full 512 GB card

**What it does.** Opening a card shows a quick first look (names and layout) at once. The full listing with sizes runs in the
background queue and replaces it when done. Free-space, duplicates, clean-up, saves and changes still use the full listing only.
Other changes: one shared scan for overlapping calls; saves copy and Mac-leftover check run one at a time, paused while the
person's work holds the computer; Games tab draws only open consoles, has content-visibility on console sections, and counts
without sorting; one collator for natural sort. A test card maker and a file-call counter support the timing.

**Files.** `scripts/make-test-card.mjs`, `test/helpers/slow-disk/*` (test-only), `src/main/test-card.ts` (test-only, never packaged),
`src/main/background.ts`, `src/main/scan-share.ts`, `src/core/listing.ts` (quick mode), `src/core/scan.ts`, `src/core/search.ts`,
`src/renderer/src/App.tsx`, `src/renderer/src/Games.tsx`, `src/renderer/src/styles.css`, `src/preload/index.ts`, `src/main/index.ts`, `src/main/saves.ts`.

**Numbers** (20,000 games, 60 consoles; "slow" = 3 ms per file call; seconds from launch)

| | card shown | overview | games list | worst freeze | file calls |
|---|---|---|---|---|---|
| before, fast | 0.9 | 2.7 | 5.0 | 0.56 s | - |
| now, fast | 0.8 | 1.7 | 3.7 | 0.18 s | - |
| before, slow | 1.7 | 7.1 | 13.9 | 1.00 s | 69,932 |
| now, slow | 0.9 | 1.7 | 6.2 | 0.19 s | 44,762 (full pass in background) |

**Done when**
- Window never freezes > 200 ms: **met** on this card (0.18 s fast, 0.19 s slow; one run each). Not checked on a real GPU.
- Overview ≤ 3 s, games ≤ 10 s, slow card: **met** (1.7 s, 6.2 s). The games list still waits for the full library read (not from names alone).
- Pull the card during first scan, size pass, games list, check, backup, and a change with several files: **tested** (test/pull-card.test.ts). The change stops after one of four files; its record says interrupted; the next check lists it; undo restores the game files exactly.
- Real app, card taken away during the first look: the screen says "The card was taken out." and the card reopens when it returns after a longer absence (6 s). A card put back within one 4-second poll is not noticed; the user must pick it in the list. Not run: a change in the app.
- Keyboard in the games list: Tab reaches console headings and buttons (sampled 6 stops). Arrow keys not tested. Search finds a game in a closed console ("Game 19990", 1 row).
- Sizes second pass: **done for the quick look** (`sizesPending`). The overview shows no sizes, so there is no "Adding up sizes…" text yet.
- Games list from names alone: **not done.**

**Tests.** Queue order, pause, stop, dropped jobs, failure isolation; scan-call counts; `matchGames` equals `searchGames`;
quick look equals full listing on a clean card; pull-the-card for five jobs (each settles, never reports a pulled card as fine,
works again on return). Related suites: 396 + new ones pass.

**If this breaks, look at** `scanCardQuick` / `cards:sizes-ready` in `src/main/index.ts` and `App.tsx`; `src/main/background.ts`;
`matchGames` in `src/core/search.ts`; the `open &&` block and `content-visibility` in the Games list.
