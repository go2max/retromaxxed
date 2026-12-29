# 301: Game fix recipes (this computer's part)

## What it does
In the Problems list: "A game starts, but breaks later" finds any game on the card, and each game row also has
"It starts, but breaks later". One step at a time: say where it breaks, look, try an emulator, open a fix file
and try its patch as a new copy, answer yes or no, save a fix as a file (exact text shown first).

## Files
- `src/core/fix-recipe.ts`: pure. Reads, checks, writes a recipe. Plain refusal reasons.
- `src/core/fix-recipe-words.ts`: the "why" list and words. No imports (the screen uses it).
- `src/core/fix-card.ts`: look (two reads), patch try (new copy, SHA-256 checked, undo), emulator try.
- `src/core/game-fix.ts`: `applyEmulatorChoice` for healthy games, same switch code as #175.
- `src/main/fix-recipe-ipc.ts`: window handlers. Files are picked and read here, kept under tokens.
- `src/renderer/src/handheld/RecipePanel.tsx`, `ProblemsList.tsx`, `handheld.css`, preload `handheld-api.ts`.
- Tests: `test/fix-recipe.test.ts`, `test/fix-card.test.ts`.

## Decisions and why
- Exact SHA-256 and size only; a title never matches a file.
- Patch: at most 4096 bytes and 256 pieces, inside the file, no overlap, same size; result SHA-256 must match.
- Size is checked with stat before any read; over 256 MB is refused.
- Emulators come from the app's list for the console. Settings: none yet (no verified per-game place).
- System: data/systems.json names plus ArkOS and other. ArkOS is preselected only for an ArkOS-family card.
- Copy protection is in the list so it can be named, and always refused.
- Saved text keeps the game title and system; no file names, folders, serials or times.
- "The two reads matched" only says the two reads agreed. The second read may come from this computer's memory
  cache, so it is not proof the card gave the same bytes twice.

## Not done or not tested
- Checksum-list step. Zip contents beyond the existing checker. Real restart test of Undo.
- Interrupted patch and a file over 256 MB (not tested). Open and save dialogs (not automated).

## Tested
- 120 recipe, card, game-fix, patch tests; 327 handheld and game-verify tests pass. tsc and build pass.
- Screenshots in the app: a broken row, and a healthy game picked by search, in both themes at 640 and 1080.
- Exact-checksum rule broken once: its test failed; restored.

## If this breaks, look at
`readRecipe` and `checkPieces` (fix-recipe.ts); `tryRecipePatch` and `planRecipePatch` (fix-card.ts);
`applyEmulatorChoice` (game-fix.ts); `registerRecipeIpc` (fix-recipe-ipc.ts).
