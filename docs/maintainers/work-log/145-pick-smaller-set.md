# Issue 145: Pick a smaller set of games (Pocket Library Builder)

- PR: #207 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/picker-select.ts`, `src/core/picker-scan.ts`, `src/core/picker-copy.ts`, `src/main/tools/game-picker.ts`, `src/renderer/src/tools/game-picker/tool.tsx`, `tool.css`, `test/game-picker-select.test.ts`, `test/game-picker-card.test.ts`

## What it does
Tool **Pick a smaller set of games**. Proposes a balanced set from the card within a size limit and copies it to a new folder on the computer. The card is only read.
- Limits: total size, games per console, which consoles, one version per title, always-include and never-include lists. Never-include wins.
- Each game gets a short reason ("Favourite", "Rated 4.5", "Picked at random", ...).
- Size counts every file a game needs: discs, `.cue` tracks, `.m3u` discs, folder games, art and saves.

## Decisions and why
- The set comes from a seed. "Pick again" changes the seed; the same seed gives the same set.
- Untick or add a game and the total is re-checked with the same rules the copy uses.

## Not done or not tested
- Tests: `test/game-picker-select.test.ts` and `test/game-picker-card.test.ts`, 50 tests, Linux, made-up files only.
- Full suite not run here (GitHub runs it).

## If this breaks, look at…
- Sizes wrong: `src/core/picker-scan.ts`. Set choice: `src/core/picker-select.ts`. Copy: `src/core/picker-copy.ts`.
