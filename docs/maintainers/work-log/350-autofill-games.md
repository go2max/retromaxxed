# Issue 350: fill in games (console folder for added games)

## What it does
- "Add games from this computer" already placed a file by itself when only one console uses its type (for example .gba). Now each planned file says where its console came from: your choice, the only console for its type, or the game sheet it belongs to.
- The preview shows a filled-in console with its reason in one line ("Only Game Boy Advance uses .gba files.") and a **Change** button. Change opens the console list with the same value.
- In "Let me decide" (and before the answer), every console choice is shown open, with the reason on each file.
- A file type that several consoles use (such as .zip) is still asked. Nothing is guessed.

## Files
- `src/core/game-import.ts`: `folderFrom` on each item, `typeChoices` on the plan, `folderReason()`.
- `src/main/tools/game-importer.ts`: sends `folderFrom`, `folderReason`, `typeChoices` (names only, no paths).
- `src/renderer/src/tools/game-importer/tool.tsx`: filled-in line with Change; uses `useHelpLevel()`.
- `src/main/index.ts`: restored the help gate wiring (see below).
- `docs/maintainers/filling-in.md`: importer row in the field list, note on the list control.
- Tests: `test/game-import.test.ts` (planner), `test/game-importer-tool.test.ts` (main process).

## Decisions and why
- The planner already had the "one console" rule. I kept it and only recorded where it came from, so the reason is the plan's fact, not text the window makes up.
- The console is a select, not `<FilledIn>`, which edits text. The same reason line and Change button are used.
- Changing a choice goes through the same replan, so the preview, Undo and the card check are unchanged.
- The window still sends only a file-type → console-id pair. A wrong pair is refused by `parseChoices` as before.

## Merge repair (please check)
- `origin/batch-5` does not have the help gate wiring in `src/main/index.ts`, and my merge of `origin/issue-348-help-level` left it out. Without it, every handler answered "No handler registered" and the screen could not read the answer. I restored the three lines (import, `installHelpGate()`, `registerHelpLevelHandlers()`, `loadHelpLevel()`) exactly as they are on the 348 branch.

## Not done
- Pictures, saves, duplicates (keep-copy choice), per-game emulator and game fixes, save format, picture size and trimming: not started.
- The mixed-folder "one Yes" with many file types was tested in the planner and with two files in the real app, not with a large folder.
- The Change button was not clicked in the real app; it is checked by reading the code only.

## Real-app check
- Sample card, two files (Mario.gba, a.zip), shots in: auto light 1080, auto dark 640, technical light 1080, technical dark 640. No errors in the page; no sideways scroll at 640.

## If this breaks, look at
- The preview shows "Choose a console" for a .gba file: `planImport` in `src/core/game-import.ts`, step 1 (`options.length === 1`).
- The preview says "No handler registered" or the question shows again: `src/main/index.ts`, the help gate lines.
- A console is filled in for a .zip: `consolesForExt` in `src/core/game-import.ts`; the list comes from `src/core/consoles.ts`.
