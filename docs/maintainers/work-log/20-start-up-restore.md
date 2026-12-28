# 20 · Put start-up files back from a backup

## What it does
Puts the screen file (`.dtb`) and `boot.ini` from a backup back on the card's BOOT partition. Nothing else is written,
and nothing is removed. One Undo puts the old files back.

- Only from a backup made from this card (same card sizes). Any other card, or a card whose screen file names differ
  from the backup's (or that has none), is refused unless the person confirms a second time.
- The whole backup is checked first. A damaged backup is refused. Each start-up file is checked by its hash.
- Shows, for each file: name, add / replace / same, the card's size and date, and the backup's size.
- A file with a bad name, a folder or link with the same name on the card, or two files with one name, is refused with a reason.
- Writes by a temporary file and a rename, reads back and compares (the shared `writeReplacing`).
- Records the change as kind "boot" with the old bytes copied first, so History can undo it.

## Files
- `src/core/boot-restore.ts`: preview (`planBootRestore`) and apply (`applyBootRestore`).
- `src/core/changes.ts`: `applyBootFiles`, `bootPartitions`, `bootRefusal`, `validateBootSteps`. Undo reuses `runUndoSaves`.
  `findRecord` and `readChanges` also look at the BOOT partition, so the record is found and listed in History.
- `src/core/save-vault.ts`: `fingerprintOfSizes` split out of `fingerprintOf` (same result), so the card identity check
  uses the same rule as the save vault.
- `test/boot-restore.test.ts`: 12 tests.

## Decisions and why
- BOOT is written, not the games partition. The issue asks for this, so the brief's "stay in the games partition"
  rule does not apply to this one writer.
- A separate writer, not `applySaves`: `applySaves` only takes console-folder saves on games partitions.
- Board check: the screen (.dtb) names must match the card's. The backup records sizes, not the board, so this is a
  "most likely" check, not proof.
- Start-up check (`start-up-check.ts`) is not run after the write. Not done yet.

## Not done or not tested
- No screen. The restore panel does not offer start-up files, so there are no screenshots and no UI tests.
- The "Undo after a restart of the app" test does not restart the app. It shows the record is on disk and undo works from it.
- Not tested on Windows. Symbolic links are not tested (a folder with the same name is).
- The 10,000-game case does not apply here.

## If this breaks, look at
- Everything refused: `planBootRestore` and the first `checkBackup` check.
- A file written with wrong bytes: `writeReplacing` in changes.ts (read-back line).
- Undo not finding the record: `findRecord` and `bootPartitions` in changes.ts.
