# Issue 50: Set aside Mac leftover files

- PR: #190 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/mac-leftovers.ts`, `src/main/tools/mac-leftovers.ts`, `src/renderer/src/tools/mac-leftovers/tool.tsx`, `src/core/changes.ts`, `src/core/types.ts`, `src/renderer/src/History.tsx`, `test/mac-leftovers.test.ts`, `test/changes.test.ts`

## What it does
Tool in Tidy up: **Mac leftover files**. Finds hidden files macOS leaves on the games partition and sets them aside through `planFiles` and `applyPlan`. Nothing is deleted; History can put them back. One ledger entry.
- `._` files with the Mac marker (bytes `00 05 16 07`): set aside.
- `.DS_Store`: set aside.
- `__MACOSX`: leftovers inside are set aside; the folder stays.
- `.Spotlight-V100`, `.Trashes`, `.fseventsd`, `.TemporaryItems`: reported only.
- A `._` file without the marker is a real file; left alone and listed with the reason.
- Saves, game lists, BIOS, themes and the app's own folder are refused.

## Decisions and why
- The marker check stops real `._` files being treated as leftovers.

## Not done or not tested
- Tests: `test/mac-leftovers.test.ts`, 13 pass, Linux only. Links skipped where the computer refuses them.

## If this breaks, look at…
- Which files count: `src/core/mac-leftovers.ts`. Set-aside and undo: `src/core/changes.ts`, `src/renderer/src/History.tsx`.
