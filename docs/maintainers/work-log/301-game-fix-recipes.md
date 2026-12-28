# 301: Game fix recipes (this computer's part)

## What it does
Inside "Games that may not start" (the Problems list), each game row has "It starts, but breaks later".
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
- Emulators only from the checker's own offers for that game. Settings: none (no verified per-game place yet).
- Copy protection: in the list so it can be named, always refused on read and on save.
- Saved text keeps the game title and the system. No file names, folders, serials or times.
- Text checks use share-format's plain-text rule, and no links.
- Undo uses the change engine, so it works after the app is closed and opened (state is on the card).

## Not done
- Checksum list step (needs a chosen list; not built).
- Zip contents: the zip is checked as a file; its inside is only checked by the existing checker.
- Undo after restart is not tested in a real restart, only by the same engine call.
- "Yes/No" save path and the two dialogs are not covered by automated tests (electron dialogs).

## Tested
- 117 related tests (game-fix, patch, patches, recipe, card) and 309 handheld and game-verify tests pass.
- `tsc --noEmit` and `npm run build` pass.
- Screenshots in the real app (sample card plus one empty game): light 1080, dark 640, light 640, dark 1080, and the Look result.
- Exact-checksum rule broken once on purpose: its test failed; restored.

## If this breaks, look at
`readRecipe` and `checkPieces` in `src/core/fix-recipe.ts`; `applyPatchPieces`; `tryRecipePatch` in `src/core/fix-card.ts`;
and `registerRecipeIpc` in `src/main/fix-recipe-ipc.ts`.
