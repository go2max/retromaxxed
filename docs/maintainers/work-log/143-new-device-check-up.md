# Issue 143: New Device Check-Up tool

- PR: #209 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/check-up.ts`, `src/core/check-up-types.ts`, `src/main/tools/check-up.ts`, `src/renderer/src/tools/check-up/tool.tsx`, `check-up.css`, `test/check-up.test.ts`

## What it does
Tool **Check a new handheld's card** (under Check and repair). One read-only pass over the card, ending in a short report that can be saved as plain text.
- The first step is the backup on this computer.
- Then chip, board, screen files, system, partitions, games, saves and free space. Each step ends in **Fine**, **Look at this**, **Unknown** or **Not available yet**.
- An unreadable part is **Unknown**; the rest still runs.
- Version, quick card test, erasing capacity test and full image show **Not available yet**.
- An on-handheld checklist (buttons, sticks, speaker, headphones, screen, charging). Ticks are kept in the window and in the saved report.

## Decisions and why
- Reuses `identify.ts` and `scan.ts`.
- The report holds no computer paths, card serials, network names or game names, so it can be shared.
- An unknown screen sequence is **Unknown**, not **Fine**.

## Not done or not tested
- Tests: `test/check-up.test.ts` (23), Linux only.
- Version, quick test, capacity test and full image are placeholders.

## If this breaks, look at…
- A step says the wrong result: `src/core/check-up.ts`.
- Report contents: `src/core/check-up-types.ts`. Run `test/check-up.test.ts`.
