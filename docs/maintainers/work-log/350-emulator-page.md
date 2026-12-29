# 350: Try another emulator, or a fix for one game

## What it does
The "It starts, but breaks later" panel now:
- checks the disc first. A cut-off or won't-start disc gets its reason and no other emulator is suggested. A PSP game says that first and suggests nothing.
- shows the usual emulator for the game with its reason and a "Change" link. Every emulator the app lists stays open under "Change".
- shows known fixes for this exact file, from `data/patches.json`, matched by name, size and SHA-256 only.
- checks every try again on apply: a made-up emulator or a stale choice is refused.

## Files
- `src/core/fix-card.ts`: `discGate`, `suggestEmulator`, `tryEmulator` (now returns a refusal with words).
- `src/core/ps1-cards.ts`: `discFindingFor` (one disc file, read only).
- `src/core/game-fill.ts`: `EmulatorChoice.core` is `string | null` (matches the rest of the app).
- `src/core/patches-match.ts`: the file match and the offer / reading-only split.
- `src/main/fix-recipe-ipc.ts`: suggestion in the options; known fixes in the look; refusal reasons on try.
- `src/preload/handheld-api.ts`, `src/renderer/src/handheld/RecipePanel.tsx`: types and the panel.
- Tests: `test/fix-disc-gate.test.ts`, `test/fix-recheck.test.ts`, `test/patches-match.test.ts`.

## Decisions
- The disc check runs before any suggestion or change. A broken file can't be fixed by another emulator.
- Known fixes are offered only by file. An entry with no file never matches, however close its title is.
- Known fixes with "idea" state, or a change the panel can't show, are reading only.
- The person's choice stays until the game or card changes (the panel resets on those props).

## Not done
- No button runs a known fix yet. Offered fixes show their words only.
- The click-through in the real app (Change, a cut-off disc, both themes, 640 and 1080 screenshots) was not done.
- PSP discs are not checked by the app; a PSP game gets the "not checked yet" words.

## If this breaks, look at
- `discGate` in `src/core/fix-card.ts`: a cut-off disc should be refused there, before `inspectGame`.
- `matchFixesForFile` in `src/core/patches-match.ts`: a known fix must match on all three of name, size and SHA-256.
