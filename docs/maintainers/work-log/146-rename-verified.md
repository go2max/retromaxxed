# 146 Game File Verifier: rename

## What it does
From the verifier's results, an exact whole-file match under another name can be renamed to the list's name.
The preview lists every file that moves and every list that changes. Confirm applies it as ONE change with ONE Undo
in History. Undo works from the card, not from memory.

## Files
- `src/core/changes.ts`: new "rename" record kind, `applyRename`, `runUndoRename`, `removeStaleTemps`.
- `src/core/rename-plan.ts`: pure preview rules (names, saves, art, gamelist, .m3u, refusals).
- `src/core/rename-game.ts`: reads a console folder and builds the moves and edits (reads only).
- `src/core/game-verify.ts`: `paths` (file id to card path) kept in the app, never sent to the window.
- `src/main/tools/verify-games.ts`: `renamePreview`, `renameApply` (ids only; preview is one-use).
- `src/renderer/src/tools/verify-games/tool.tsx`: "Rename to ..." button, preview panel, Rename, Cancel.
- Tests: `test/rename-change.test.ts`, `test/rename-kill-harness.ts`, `test/rename-game.test.ts`, `test/rename-plan.test.ts`.

## Decisions and why
- Order: check everything; write the record ("running", with every step) BEFORE the first rename; copy
  originals of edited files; moves; text edits. A failure undoes what was done, newest first. If all is back,
  the record says "undone" and the outcome is "failed". If not, it stays "running" and Undo offers to finish.
- Undo reads the card: a file at "to" with "from" free is moved back; both or neither is left alone and said so.
  Running Undo twice does nothing extra.
- Unknown record kinds are not listed and Undo refuses them (an older app does the same).
- Capital-only renames are refused. Room is checked with statfs before anything moves; a short card gives "other".

## Not done or not tested
- The verify window was not looked at on screen: choosing a checksum list needs a file dialog that the
  screenshot script can't drive. Layout is plain (existing classes), but it is unseen.
- No test drives the tool's Confirm through the Electron window.
- Saves: the check is that the save file name still matches the new name and is a save kind (`isSaveFileName`);
  saves.ts has no lookup of its own. PSP saves, ArkOS layouts and two games sharing a name are refused or not handled.
- "Failed" outcomes give plain reasons from ChangeFailure only (no separate "no room" reason).

## If this breaks, look at
- `runRename` in src/core/changes.ts (order of steps and the rollback), and `runUndoRename`.
- `previewGameRename` in src/core/rename-game.ts: a refusal that seems wrong comes from `planRename`.
