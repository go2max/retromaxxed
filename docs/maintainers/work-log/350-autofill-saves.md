# 350: Fill in saves and the emulator per game (core part)

**What it does.** Pure rules for the save pages and the per-game emulator. The save rules say which game a save belongs to (only on one exact name match), the format a save needs (only from `data/save-pairs.json`, else unknown), which copy is newer (only when both dates can be trusted), and refuse any name already taken. The emulator rule reports a disc that fails the disc check first and suggests no other emulator for it; otherwise it keeps the game's own choice or fills the console's first choice from `data/emulators.json`.

**Files.**
- `src/core/save-fill.ts` (new): game match, format, newer copy, free-name guard, typed-choice keeping.
- `src/core/game-fill.ts` (new): emulator per game.
- `test/save-fill.test.ts`, `test/game-fill.test.ts` (new).
- `docs/maintainers/filling-in.md`: a section for these rules. The field table is unchanged for the save pages, because no screen uses the rules yet.

**Decisions and why.**
- A date is trusted only from 2000 to one day ahead. Handhelds often reset to an early date, so a 1970 or 2000 date is treated as a wrong clock and both dates are shown.
- Saves less than a minute apart are not called newer.
- Format comes only from the data file. The file name the emulator reads is not filled in, because no data file proves it.
- The typed choice is kept while the card and game are the same. A changed key clears it.
- Game fixes matched by file are not filled in.

**Not done.**
- No screen uses these functions yet: Saves, SaveShare, BackupRestore and save-convert still ask everything by hand. The field table says so.
- No real-app run and no screenshots, so the 640 and 1080 and light and dark checks in the brief are not done.
- The "Change" button wiring and the per-field Undo are not built.
- Game fixes matched by file are not built.

**Tests.** `test/save-fill.test.ts` and `test/game-fill.test.ts`: 24 tests. Covers: can tell, can't tell, same game under two names, damaged or empty names, a wrong clock (1970, the 2000 reset edge, a future date), one copy with a save, a taken name, the typed choice kept, and a changed game or card clearing it. Breaking the clock check fails two tests; restored, all pass. `tsc --noEmit` clean.

**If this breaks, look at.** The date check in `trusted` and `newerCopy` in `src/core/save-fill.ts`. The disc-first order in `emulatorFill` in `src/core/game-fill.ts`.
