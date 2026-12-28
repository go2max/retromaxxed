# Issue 122: Why won't it save? (read-only check)

- PR: #196 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/why-no-save.ts`, `src/main/tools/why-no-save.ts`, `src/renderer/src/tools/why-no-save/tool.tsx`, `tool.css`, `test/why-no-save.test.ts`

## What it does
Tool **Why won't it save?** (Check and repair). Asks three questions (what did not save, one game or all, how the handheld is switched off), then reads the card. Writes no test file, changes nothing.
Checks: free space, games partition read-only (from what the computer reports), unreadable folders, empty saves (listed with game name), zero-byte game files, two saves that could hold the same progress, odd-sized battery saves, dates in the future or before 2020, saves that may belong to a renamed game.
Findings are graded: **strong** (could stop saving; only these can give a "likely cause"), **possible**, or **hint**. A healthy card gives "No problem found on the card.", then what the card cannot show.

## Decisions and why
- Grading keeps "likely cause" for proven problems only.
- Read-only probe is injected in tests, since no real card was used.

## Not done or not tested
- Tests cover healthy, full, read-only (injected), empty save, zero-byte game, duplicate names. Linux only.
- No real card with a real save problem was used.

## If this breaks, look at…
- Wrong grade or cause: `src/core/why-no-save.ts`. Run `test/why-no-save.test.ts`.
