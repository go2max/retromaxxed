# 383 Saves that land in the right place

## What it does
After a copy, a backup restore, a fill, or a bring-over, the app reads the card's saves and says, in one line under
the result, whether they sit where the emulator looks. Read only. The card is not changed by looking.

## Files
- `src/core/save-place.ts`: the rules (`judgeSave`), the one-line summary (`savePlaceLine`) and the card check (`checkSavePlace`).
- `src/main/tools/save-place.ts`: read-only tool action `check`, called through `runTool`. Checks `checkDrive` first.
- `src/renderer/src/SavePlaceLine.tsx`: the line. Shown in the bring-over, card-to-card copy, restore and fill results.
- `test/save-place.test.ts`: 15 tests.

## Decisions and why
- "Beside its game" is the rule for in-game saves and states. `readSaves` already matches a save to a game in the same
  folder; a save with no game beside it is "most likely not used". The repo has no source for RetroArch's own folder.
- Sizes are checked only where `data/save-pairs.json` lists them (GBA). Anywhere else the reason says "size not checked".
- PSP: two known places (`psp/PSP/SAVEDATA`, `psp/ppsspp/PSP/SAVEDATA`). Another SAVEDATA place is "not known".
- Memory cards: "not known". Unreadable or too-big saves: "not known". Never "fine".
- Up to three problems are named on the line; the rest are counted.
- The check runs after the copy, outside the busy flag, so it never holds the card.

## Not done (see the PR table)
- Repair offer for a save with only a wrong name or type: not built. No preview or Undo for it.
- Auto-save "Write in-game saves to the card" as the default for a new card, and the one quiet suggestion for an
  existing card: not built. They need the handheld settings screen and a per-card memory of the suggestion.
- Not tried on a real handheld. RetroArch's actual save folder is not checked against any source.
- Screens not looked at in the real app (no display here); the change is one line under each result.

## Tested
- Pure rules: beside-game fit, size fit and misfit, no game, empty, unreadable, PSP known and unknown places, memory cards.
- Summary line: no saves, not known never "All", unreadable, three named then "And N more".
- Fake card: empty card, save beside game plus an orphan save, card unchanged by looking.
- Break test: making the "no game beside" rule never fire fails 2 tests. Restored, 15 pass.
- House tests run: card-writers, filling-in-fields, always-asked, help-coverage, help-word-links, theme-contrast,
  temp-folders, tools-folder, handheld-screen-values, handheld-always-asked, guide-names. Also save-kinds, save-list, save-convert.

## If this breaks, look at
- `judgeSave` in `src/core/save-place.ts` (the rules), then `KNOWN_PSP_PLACES` for PSP.
- `src/renderer/src/SavePlaceLine.tsx` if the line is missing after a result; it shows nothing until the check answers.
- `data/save-pairs.json` for sizes. A size that is wrong here makes a good save look like a problem.
