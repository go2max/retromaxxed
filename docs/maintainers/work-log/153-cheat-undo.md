# 153 Cheat Manager: save through History

## What it does
- Saving a game's cheats now goes through the change log. History lists it as "Saved cheats for <game>".
- Undo puts back the exact old cheat file. If the save created the file, undo removes it, but only while it is still exactly what was saved.
- A cheat file that is there but can't be read is shown as "Couldn't read this game's cheat file", never as missing or empty.
- A game with no cheat file says so: "This game has no cheat file yet. Add a code below and one is made for it."

## Files
- src/core/changes.ts: `applyCheatFile` (narrow, cheats/<folder>/<game>.cht only, one file). Undo and record checks accept that path. A new file gets its folders made and recorded. ENOSPC is now "no-room".
- src/core/cheats.ts: `write` calls `applyCheatFile` after the same checks as before. Unreadable files return `unreadable: true`.
- src/core/types.ts: `GameCheats.unreadable`.
- src/renderer/src/Cheats.tsx: the two messages above.
- test/cheats.test.ts: new tests for no file, unreadable, and undo. Three failure tests now expect "other" because the card is still there.

## Decisions
- Reused the existing edit change (keeps the original bytes in the archive), rather than a second undo system.
- No removal path exists for cheat files. Saving zero codes writes `cheats = "0"` and keeps the file, as before.
- Undo leaves empty `cheats/<console>` folders that a save made. Only the file is removed.
- Every save now adds a History record under `.rk3326-studio/`. The "changes only the cheats folder" test allows for this.

## Not done or not tested
- Not tested on a real card or in RetroArch (the Done-when lines for hardware are on #305).
- The screen was not looked at in the app. The two new messages have no screenshot.
- Undo has no "Try again" button for an unreadable file. Reopening the game does the same.

## If this breaks, look at
- The `write` function in src/core/cheats.ts, and `runEdits` and `undoEdit` in src/core/changes.ts.
- Tests: test/cheats.test.ts ("undo of a cheat save", "a cheat file that is there but cannot be read").
