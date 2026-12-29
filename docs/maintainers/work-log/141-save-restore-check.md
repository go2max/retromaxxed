# 141: Save restore: check that only the chosen game changes

## What it does
Putting an older save back replaces only that game's save file. The file it replaces is copied first (to the card's saves-before folder and to the vault), and undo puts it back exactly. This change adds a check that another game's save is left alone.

## Files
- `test/saves-restore.test.ts`: the existing "replaces a save with an older version" test now also has a second game's save and checks it is the same after the restore, and that the preview lists only the chosen file.

## Decisions
- No app code changed. The audit's gap ("replaced file appears as a new version") was already covered by the test "takes a copy of the card's current save into the vault before replacing it".

## Not done or not tested
- Break check for the new assertion was not run. A one-line break that would fail only this assertion was not found quickly.
- "A restored in-game save loads on the handheld" needs a real card and handheld.
- Timeline screen, pinning and keep-count settings are not changed here.

## If this breaks, look at
`planRestore` and `applyRestore` in `src/core/save-restore.ts`: the list of files each chosen version writes.
