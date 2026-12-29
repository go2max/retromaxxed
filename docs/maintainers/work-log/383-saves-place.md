# 383 Saves that land in the right place

## What it does
- After a bring-over, a card-to-card copy, a backup restore or a fill, one line under the result says whether the
  saves sit beside their game. "Show all" lists every problem. Read only.
- Saves tab: "Saves that could be put right". A save whose name ends in a copy mark ("Zelda (1).srm") with its game
  beside it is offered a rename to the game's name. Preview, then "Put right". One rename, one Undo in History.

## Files
- `src/core/save-place.ts`: rules (`judgeSave`), the line (`savePlaceLine`), the card check (`checkSavePlace`).
- `src/core/save-place-words.ts`: the one limit the window needs (kept free of Node imports).
- `src/core/save-repair.ts`: the repair rows, preview and apply (through `applyRename` in changes.ts).
- `src/main/tools/save-place.ts`: tool actions `check`, `repairs`, `repairPreview`, `repairApply`.
- `src/renderer/src/SavePlaceLine.tsx`, `src/renderer/src/SaveRepairs.tsx`; hooked into four result screens and Saves.tsx.
- Tests: `test/save-place.test.ts` (15) and `test/save-repair.test.ts` (9), plus the house tests listed in the earlier note.

## Decisions and why
- "Beside the game" is where the emulator most likely looks; a save with no game beside it is most likely not used.
- Repairs are renames only. A type problem is not offered: no rule says which ending a console's emulator reads.
- A save with the right name already beside it: both are shown, nothing is offered. Nothing is ever written over.
- Sizes are checked only where data/save-pairs.json lists them (GBA). Elsewhere the line says the size is not checked.
- The window gets keys and plan ids only. A bug found while running the app: a Node import in the window bundle
  broke the whole screen; the window now imports only type and word files.

## Not done
- New card: "Write in-game saves to the card: every minute" as a filled-in value in the handheld step. Not built.
- Existing card with helper.json "autosave": 0: the quiet line with "Turn it on" and "Not for this card". Not built.
- Not tried on a real handheld. RetroArch's save folder is not checked against any source.

## If this breaks, look at
- `judgeSave` in `src/core/save-place.ts`; `repairRows` in `src/core/save-repair.ts` (the copy-mark and game-beside rules).
- `src/renderer/src/SavePlaceLine.tsx` for a missing line: it shows nothing until the check answers.
- `data/save-pairs.json` for sizes.
