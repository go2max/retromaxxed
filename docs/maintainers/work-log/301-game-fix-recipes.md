# 301: Game fix recipes (this computer's part)

## What it does
In the Problems list: "A game starts, but breaks later" finds any game on the card (the Games tab's search), and each
game row also has "It starts, but breaks later". The same panel opens for both.
One step at a time: say where it breaks, look at the game, try an emulator the checker offers, open a fix file
and try its patch as a new copy, say yes or no, and save a fix as a file (exact text shown first).

## Files
- `src/core/fix-recipe.ts`: pure. Reads, checks and writes the recipe. Refuses with plain reasons.
- `src/core/fix-recipe-words.ts`: the fixed "why" list and its words. No imports, so the screen can use it.
- `src/core/fix-card.ts`: card side. Look (two reads), try a patch (new copy, SHA-256 checked, undo), emulator via #175.
- `src/main/fix-recipe-ipc.ts`: window handlers. Picks and reads files here; keeps them under tokens.
- `src/preload/handheld-api.ts`, `src/renderer/src/handheld/RecipePanel.tsx`, `ProblemsList.tsx`, `handheld.css`.
- Tests: `test/fix-recipe.test.ts` (31), `test/fix-card.test.ts` (12).

## Decisions and why
- Exact SHA-256 and size only. A title never matches a file.
- Patch: at most 4096 bytes and 256 pieces, inside the file, no overlap, same size. Result SHA-256 must match.
- Emulators come from the app's list for that console. A game the checker flags uses the checker's offer; a healthy
  game uses `applyEmulatorChoice` in game-fix.ts, which calls the same switch code as #175. Settings: none yet.
- System choices: data/systems.json names, plus ArkOS and other. ArkOS is preselected only when identifySystem
  sees an ArkOS-family card (EASYROMS plus boot.ini). Nothing is preselected otherwise.
- Size is checked with stat before any read. Files over 256 MB are refused (MAX_OUTPUT_BYTES).
- A patch that is interrupted is reported as interrupted, with History as the way back.
- "The two reads matched" only says the two reads agreed. The second read may come from this computer's memory
  cache, so it is not proof that the card gave the same bytes twice.
- Copy protection: in the list so it can be named, always refused on read and on save.
- Saved text keeps the game title and the system. No file names, folders, serials or times.
- Text checks use share-format's plain-text rule, and no links.
- Undo uses the change engine, so it works after the app is closed and opened (state is on the card).

## Not done
- Checksum list step (needs a chosen list; not built).
- Zip contents: the zip is checked as a file; its inside is only checked by the existing checker.
- Undo after restart is not tested in a real restart, only by the same engine call.
- Interrupted patch and a file over 256 MB are not tested (a real 256 MB file is slow to make in a test).
- The healthy-game path was checked in the app (screenshots) and by tests; the save path for it is not.
- "Yes/No" save path and the two dialogs are not covered by automated tests (electron dialogs).

## Tested
- 53 recipe, card and game-fix tests and 309 handheld and game-verify tests pass.
- `tsc --noEmit` and `npm run build` pass.
- Screenshots in the real app: a broken game row, and a healthy game picked by search (light 1080, dark 640, light 640, dark 1080).
- Exact-checksum rule broken once on purpose: its test failed; restored.

## If this breaks, look at
`readRecipe` and `checkPieces` in `src/core/fix-recipe.ts`; `applyPatchPieces`; `tryRecipePatch` in `src/core/fix-card.ts`;
and `registerRecipeIpc` in `src/main/fix-recipe-ipc.ts`.
