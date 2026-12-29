# 356 Card problem list: one list, worst first

**Status: built, on the Check-up page, tested through the tool. Not yet on the real stock card (#305).**

## What it does
- One list at the top of the Check-up page ("Look for problems"; Stop while it runs; "Look again"). Problems first, worst first, each with one line of what to do and a button to the tool that helps.
- Order: card file list (don't write) → damaged files → shut-down → clock → duplicate games → Mac leftovers → save settings → files worth a look. Then "Couldn't check (not known to be fine)".
- A check that ran and found nothing is named in the notes. Nothing found: "Nothing found in what could be read."

## Files
- `src/core/card-problems.ts`: the list (pure; takes the results the checks already made).
- `src/main/tools/check-up.ts`: action `problems`. Reuses the file-list check, the damaged-files check (per partition, merged), Space Saver's lines, and the handheld report.
- `src/core/handheld.ts`: `readHandheldReport`, the one reader of the handheld app's settings report for the clock and the save setting.
- `src/renderer/src/tools/check-up/ProblemList.tsx` and `check-up.css`: the screen.
- `src/core/exfat-check.ts`: exports `DIRTY_SENTENCE`.

## Decisions
- Clock: from the handheld report on the card. No report: "not asked" (a note, no item).
- Save settings: the report's `autosave=0` line means saves only on closing. No such line: unknown. The handheld app does not write that line today, so this is unknown on every real card until it does. Not changed here: it needs the handheld app to write the line.
- The save-settings button goes to "Why no save"; the Saves tab's own text mentions a setting ("Write in-game saves to the card") that the handheld app does not have.
- Unknown items sort after every problem and never say "fine".

## Tests
- `test/card-problems.test.ts`: made-up card with every fault; 40,000 healthy files (no false alarm, stoppable); unknown never fine.
- `test/card-problems-tool.test.ts`: made-up all-faults card through the `problems` action: eight problems in the defined order; no report → clock not asked, save setting unknown; not a card → refused; stopped → stopped.
- Broke the "ok" rule once: two tests failed.

## Pictures
- Real app, sample card with made-up faults on its games folder, light 1080 and dark 640: `work/362/shots-problems/01-problems-1080-light.png`, `02-problems-640-dark.png` (scratch folder, not in git). The sample card is not exFAT, so the file-list and shut-down items are not in those pictures (they are in the tool test).
- The Stop state and the "Nothing found" line were not pictured.

## Not done / not tested
- The stock card (#305). Windows.
- Duplicate games showed one line "couldn't read" beside a found line on the sample card. Not run down yet.
- Clock and save items have no picture (sample card has no handheld report).

## If this breaks, look at
- `buildProblemList` in `src/core/card-problems.ts`: ordering and the "ok" rule.
- `problems` in `src/main/tools/check-up.ts`: `mergeHealth` and the null paths.
- `readHandheldReport` in `src/core/handheld.ts`.
