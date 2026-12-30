# Hunt 3: saves — read failures, newer files, shrunk saves

## What it does
Four fixes, one commit each, all in the saves area:
1. A copy-choice file (keep a copy on/off per card) that can't be read for a reason other than "missing"
   (locked, busy, I/O) is no longer taken as "no choices" and written over. The page says it couldn't be read.
2. A copy-choice file written by a newer app is no longer moved aside or overwritten by an older one. The page says
   "changed by a newer version of the app" and offers no change.
3. The saves list (vault index) that can't be read is no longer moved aside as damaged. The run stops with a plain message.
4. The card's kind choices file: same as 1; a kind can't be saved over an unreadable file.
5. A handheld save that legitimately shrank (under half of the last copy) is kept as a new copy marked smaller,
   instead of being skipped. Copies are never removed on the handheld side, so the bigger copy stays.

## Files
- src/core/save-keep-choice.ts, src/main/saves.ts, src/renderer/src/KeepSavesAsk.tsx (1, 2)
- src/core/save-vault.ts (3)
- src/main/card-kinds.ts (4)
- src/core/handheld-wifi-saves.ts, src/core/wifi-copies.ts (5)
- Tests: test/save-keep-newer.test.ts, test/save-vault-unreadable.test.ts, test/card-kinds-unreadable.test.ts,
  test/handheld-wifi-saves.test.ts (updated for 5).

## Decisions
- Refuse, don't merge: a newer file or an unreadable file is never rewritten.
- Only a missing file counts as "none". Any other read error counts as "couldn't be read".
- For 5, the marked copy is a new version with `smaller: true`. Restore lists it like any copy; the window does not yet show the mark (not built).

## Not done or tested
- Windows locks were simulated with an injected EBUSY (vault test) and a directory in place of the file (choice tests).
- The card's kind choices still read a failed file as "no choices" when showing them (only saving was fixed).
- If undoing a failed two-step rename also fails, the card can be left with the temporary name `.rk3326-tmp`; the window
  says only "failed". Suspicion, not built.
- Sharing a save: multi-file saves in sub-folders are stored by file name only. Two files with the same name in
  different folders would collide. Suspicion, not tested.
- Not covered in depth: save states beyond the conversion refusal, PS1 card repair write path, save place and repair.

## If this breaks, look at
src/core/save-keep-choice.ts (`readText`, `isNewer`), src/core/save-vault.ts (`readJsonFile`, `loadIndex`),
src/core/handheld-wifi-saves.ts (`copyOne`).
