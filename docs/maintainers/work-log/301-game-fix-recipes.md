# 301: Game fix recipes (part 1: the file format and its checks)

## What it does
Defines the "fix recipe": one small text file that says what worked for one exact game file.
This part reads, checks and writes that file. It does not touch the card and does not change the screen yet.

## Files
- `src/core/fix-recipe.ts`: pure. Reads a recipe (refuses with plain reasons), checks a patch, applies a patch
  in memory and checks its result SHA-256, writes the exact recipe text, compares two reads.
- `test/fix-recipe.test.ts`: 30 cases, made-up bytes only.

## Decisions and why
- A recipe matches only the exact file: its size and SHA-256. The title is shown but never used to match.
- Patches: at most 4096 changed bytes and 256 pieces, every piece inside the file, no overlap, size unchanged.
  The result SHA-256 must match, or nothing is returned.
- Emulators are accepted only from the app's own list for that console (`emulatorChoices`).
- Settings: none are accepted. `KNOWN_SETTINGS` is empty until a per-game location is shown from RetroArch's or
  the system's docs or source, as the brief asks.
- "Copy protection" is in the fixed list so it can be named, but it is always refused, on read and on save.
- The saved text has no file names, folders or times. It does have the game title, because the issue's recipe
  format lists it. Say if you want the title left out.

## Not done (for the next PR)
- Card side: the "Look" step (read twice, size and checksum, BIOS via the existing checker, checksum list).
- Card side: the "Try" step for a patch (a new copy beside the game through `applyStreamedFiles`, with undo).
- Screen: the "It starts, but breaks later" section in the Problems list, the "Did it get past that spot?" answer,
  and the "Save this fix as a file" dialog.
- Zip games are checked as the file on the card only; the inside of the zip is not checked yet.

## Tested
- 30 tests pass. The `npx tsc --noEmit` check passes.
- The exact-checksum rule was broken once on purpose; the "wrong result checksum" test failed, then the rule was restored.

## If this breaks, look at
`readRecipe` and `checkPieces` in `src/core/fix-recipe.ts`, and `applyPatchPieces`, the only place a patch's bytes are built.
