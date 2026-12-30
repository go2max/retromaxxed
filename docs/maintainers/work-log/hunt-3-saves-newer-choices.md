# Hunt 3: saves — keep-a-copy choices from a newer app

## What it does
The per-card "keep a copy of saves" choices (off / told / last run) live in one small file in the app's data folder.
A file written by a newer version of the app used to be moved aside as "damaged" by an older version, and the older
version then wrote its own file over it. The newer choices were lost and copying came back on for cards the person had
turned off. Now an older version leaves a newer file alone: reads give no choices, and changes are refused with a plain
message, and nothing is written.

## Files
- src/core/save-keep-choice.ts: `isNewer`, used by `readRecords` (no rename) and by `change` (refuses before writing).
- test/save-keep-newer.test.ts: a newer file stays byte-for-byte; a change is refused; a genuinely damaged file is still set aside.

## Decisions
- Refuse, don't merge. Merging two formats could lose a field the newer app means.
- The damaged-file rule is unchanged, so a broken file still counts as none and is kept under a dated name.

## Not done or tested
- Reading a newer file still counts as "no choices", so the Saves tab shows copying ON for a card the newer app
  turned off. The fix would need the window to show "saved by a newer version" (a small page change; not built here).
- Not tested on Windows. Not run in the real app.
- A read that fails for another reason (for example a file locked by antivirus on Windows) is also treated as "no
  choices", and the next change would then overwrite the file. Not proven here; suspicion only.

## Done when (text for the coordinator; no pull request opened)
- Fault: older app moves a newer keep-choices file aside and overwrites it. Fixed. Test: save-keep-newer.test.ts
  (failed on the code before the fix, passes after).
- tsc --noEmit: passes. save-keep-choice and save-keep-copy tests: pass.

## If this breaks, look at
src/core/save-keep-choice.ts: `isNewer`, `readRecords`, `change`. The saves tab reads these through src/main/saves.ts.
