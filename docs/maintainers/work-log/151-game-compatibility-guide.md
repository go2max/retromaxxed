# Issue 151: How well do my games run? (Game Compatibility Guide)

- PR: #205 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/compatibility.ts`, `src/core/compatibility-format.ts`, `src/main/tools/game-guide.ts`, `src/renderer/src/tools/game-guide/tool.tsx`, `AddResult.tsx`, `tool.css`, `docs/compatibility-guide.md`, `test/compatibility.test.ts`, `test/compatibility-data.test.ts`, `test/game-guide-tool.test.ts`

## What it does
Tool **How well do my games run?** (Games group). For each game on the card it shows rating, emulator, helpful settings, system version, handheld and date from the guide. "Not tested yet" when there is no result. Results live in `data/compatibility/`, one file per console. Read-only.
Also: an **Add a result** form that writes text for a GitHub issue or pull request, with a Copy button. Nothing is sent anywhere.

## Decisions and why
- The guide ships **empty**: no handheld was available for testing, and no public source had its licence checked.
- Format check runs as a normal test, so a bad entry fails the pull request and names the file and entry.
- Newest result first; results are not averaged.

## Not done or not tested
- Tests: 21 pass, Linux only. Includes a 10,000-game / 5,000-result timing run with a loose bound.
- No real results are in the data.

## If this breaks, look at…
- A data entry rejected in CI: `src/core/compatibility-format.ts` (the message names the file).
- Matching names across file endings and region tags: `src/core/compatibility.ts`.
