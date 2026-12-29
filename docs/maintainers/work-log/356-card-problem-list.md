# 356 Card problem list: one list, worst first

**Status: core and tool built and tested. The window screen is not built yet.** The list is one tool action, `problems`, on the check-up tool.

## What it does
- Joins what the existing checks already found into one list, worst first: card file list (damaged, "don't write"), damaged files, improper shut-down, wrong clock, duplicate games, Mac leftovers, files worth a look.
- Anything that could not be read, stopped, or not run is "unknown" and comes after every problem. It is never listed as fine.
- A check that ran and found nothing is named in `ok`. A healthy card gives an empty list.
- Each problem says what to do and links to the tool that helps (`card-errors`, `check-up`, `space-saver`, `mac-leftovers`). The clock has no link yet.
- Sentences carry counts and plain words only. No file names, no paths.

## Files
- `src/core/card-problems.ts`: the one list (pure; takes the results the checks already made).
- `src/main/tools/check-up.ts`: action `problems`. Reuses `refreshCardFiles`, `checkCardHealth` (per partition, merged), `gatherSpaceSaver` and `summariseSpaceSaver`.
- `src/core/exfat-check.ts`: exports `DIRTY_SENTENCE` so the shut-down finding is read from its own sentence.
- Tests: `test/card-problems.test.ts` (made-up card with every fault; 40,000 healthy files, no false alarm, stoppable; unknown never fine), `test/card-problems-tool.test.ts` (made-up folder card through the tool).

## Decisions
- No second check. Save settings have no automatic check in the app (Why no save needs the person's answers), so the list says so in a note and does not call it fine.
- The clock is asked by the window today (`clockAsk` in the Handheld tab). The tool does not have the handheld's settings, so the list notes that the clock was not asked. Nothing is claimed for it.
- Unknown items sort after all problems, so a problem is never hidden behind a "couldn't read".

## Not done / not tested
- The screen: the check-up page does not show this list yet. Looked at: no screenshot (no display run).
- Real stock card (#305): not checked.
- Clock inside the list; save settings inside the list.
- Windows: not run.

## If this breaks, look at
- `buildProblemList` in `src/core/card-problems.ts`: ordering and the "ok" rule.
- `problems` in `src/main/tools/check-up.ts`: `mergeHealth` and the null-on-failure path.

## Done when (for the coordinator's pull request)
| Line | Status | Test |
|---|---|---|
| Made-up card with all faults gives one list, worst first, each with what to do | met (list and tool; no screen yet) | `card-problems`: "a made-up card with every fault…"; `card-problems-tool` |
| Healthy card with 40,000 files: no false alarm, stoppable | met | `card-problems`: "a healthy card with 40,000 files…" |
| What could not be read is unknown, never fine | met | `card-problems`: "what could not be read is unknown…" |
| Seen on the real stock card | not met (#305) | — |
