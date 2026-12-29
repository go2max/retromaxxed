# 349: "Let me decide" shows the suggested values (first portion)

## What it does
- Step 2 (which system) is filled in the same way in both ways. "Let me decide" now shows the filled-in system with its reason and every other system under "Other systems". Before, it filled nothing.
- A choice the person makes is now marked as theirs. Before, choosing a system kept the old "filled in" mark, so a later board change could clear the person's choice.
- The field list in docs/maintainers/filling-in.md now has a row for every page with a control (16 were missing). Duplicate rows are merged. Two wrong paths are fixed.
- A new test compares the pages with the list, in both directions.

## Files
- src/core/system-fill.ts: `autoFill` removed from the input. The way is not an input.
- src/main/move.ts: no `autoFill`; `move:choose-system` clears `systemFrom`.
- src/renderer/src/move/StepSystem.tsx: fill runs in both ways; the filled option shows in both.
- test/system-fill.test.ts, test/set-up-ipc.test.ts: tests that said "Let me decide fills nothing" now say the new rule.
- test/filling-in-fields.test.ts: new.
- docs/maintainers/filling-in.md.

## Decisions
- Changed in code, not only in docs: the old rule was in the code and the tests, so the code moved.
- Other fill sites already show their reason in both ways (BackupRestore partition, the games card name, the model pick, the card roles). Checked by reading, not by a screen test.

## Not done (still in #349 and its siblings)
- Other fill sites that still check `level === 'auto'` before filling or showing a reason: HandheldTab (clock, time zone), ArtPictureChange, shrink-pictures, UseAsPicture, CompleteGames, disc-playlists, game-importer, save-convert, wifi-file, Saves/SaveShare. These belong to #350-#352 and are not changed here.
- "Erasing, deleting... never answered in advance": no test for it yet.
- No screen was looked at; the change is in the step's logic and text only.

## Tested
- tsc --noEmit: passes.
- test/system-fill, set-up-ipc, help-gate, help-coverage, help-level, filling-in-fields, move*: 118 pass.
- The field-list test was broken once on purpose (one row removed): it failed, then the row was put back.

## If this breaks, look at
- decideSystemFill in src/core/system-fill.ts, and the `move:fill-system` handler in src/main/move.ts.
- The field list: test/filling-in-fields.test.ts reports the file or row that is missing or stale.
