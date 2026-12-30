# 365: Speed of the guided set-up against plain tools

**What it does.** `scripts/measure-set-up.mjs` times the app's own steps on card files (no device is opened) and the plain tools on the same files. Fast run: `node scripts/measure-set-up.mjs` (2 GB cards). Slow run: `--slow` (1280 MB cards, writes limited to 20 MB/s, 3 ms per write under 64 KB). It prints a table and one JSON line, and deletes its work folder.

**Figures** (one run each, this computer's disk; seconds)

| Step | App | Plain | App ÷ plain |
| --- | ---: | ---: | ---: |
| Copy the old card, 2 GB, read back (fast) | 6.3 | 6.4 | 0.98 |
| System write, 289 MB, one write, read back (fast) | 1.9 | 0.5 | 4.0 |
| Games: 5,000 small + 20 large, 1.38 GB, read back (fast) | 21.1 | 4.5 | 4.7 |
| Games, plain cp with a sync of each file, then checksums (fast) | 21.1 | 4.9 | 4.3 |
| Copy the old card, 1.25 GB (slow) | 3.4 | 3.6 | 0.96 |
| System write, 81 MB (slow) | 4.7 | 4.2 | 1.1 |
| Games, 850 MB (slow) | 62.0 | 60.2 | 1.0 |

**Why the system write is 4× on a fast disk.** Hashing the system part of the copy takes 0.4 s. The helper then composes from the copy again, writes, and reads the card back, 1.4 s. `dd` reads once and `cmp` reads twice. Each extra read is a check, so it stays.

**Why the games fill is 4.7× on a fast disk.** The per-file sync is not the cause (the plain row with a sync of each file is 4.3×). Reading the copy through the app's exFAT reader alone takes 4.6 s for 850 MB. The rest is the app's per-file work: a hash while copying, a read back of each file, a last read of the whole set, and the rename from a temporary name. Each is a check the app runs on purpose. Removing one would lose a check, so nothing is changed on this branch.

**Conclusion.** Copying the old card is as fast as plain tools. The app's extra work costs about 4× in these two steps on a fast disk, but a few seconds to tens of seconds in absolute terms. On a card-like target (20 MB/s) the app is within 1.1× of plain tools, because the card's write speed sets the time. Real cards may differ.

**What this can't show**
- It is not a card. No flash write behaviour, controller cache, real `fsync` cost or differences between makers. The slow run is a model.
- Only writes are slowed. The copy step reads the card and writes to a folder, so it is unchanged in the slow run. Slow card reads are not modelled.
- The plain games copy reads a folder with equal files. This computer cannot mount exFAT, so the app's time includes reading the exFAT partition and the plain time does not.
- Not measured: eject, the macOS permission prompt, Spotlight, the helper's start-up, the window.
- One run per row, so no spread. The page cache was dropped before each step.
- Making the fixtures (about 2 GB) is not timed. The fast run takes about one minute. The slow games step takes about three minutes, because three passes at 20 MB/s are needed.

**Not done:** no change to the app. No vitest test (the script runs when loaded, so tests cannot import it). The app's own tests are unchanged.

**If this breaks, look at:** `PRELOAD_C` (the write wrapper) and `layoutFor` in `scripts/measure-set-up.mjs`; `fillFromCopy` there, which copies the calls in `copyGamesTo` (`src/main/new-cards.ts`).
