# 20 · Put start-up files back from a backup

## What it does
Puts the screen file (`.dtb`) and `boot.ini` from a backup back on the card's BOOT partition. Nothing else is written,
and nothing is removed. One Undo puts the old files back.

- Only from a backup made from this card (same card sizes). Any other card, or a card whose screen file names differ
  from the backup's (or that has none), is refused unless the person confirms a second time.
- The whole backup is checked first. A damaged backup is refused. Each start-up file is checked by its hash.
- Shows each file: name, add / replace / same, card size and date, backup size and date.
- Bad names, a folder or link with the same name, or two files with one name: refused, with a reason.
- Writes by temporary file and rename, reads back and compares (`writeReplacing`).
- Records the change as kind "boot"; the old bytes are copied first, so History can undo it.
- Up to 64 files at once. More are counted in the preview and named as left out.
- After the write, the existing start-up check runs on BOOT (`checkStartUpFolder`) and reports what is missing.
- Card pulled out mid-write: "Not finished: put the card back in and press Undo or try again."
- On the Backup page: "Put start-up files back" beside "Put saves back" (`src/renderer/src/StartUpRestore.tsx`).

## Files
- `src/core/boot-restore.ts`: preview (`planBootRestore`) and apply (`applyBootRestore`).
- `src/core/changes.ts`: `applyBootFiles`, `bootRefusal`, `validateBootSteps`; undo reuses `runUndoSaves`. `findRecord`
  and `readChanges` also search BOOT, so History lists and finds the record.
- `src/main/saves.ts`, `src/preload/saves-api.ts`: `bootrestore:plan` and `bootrestore:apply`. The window sends an id,
  a listed name, a preview id and a yes or no. Never a path.
- `src/core/save-vault.ts`: `fingerprintOfSizes`, split out of `fingerprintOf` (same result).
- `src/renderer/src/StartUpRestore.tsx` (screen), `Backup.tsx` (button). `test/boot-restore.test.ts`: 19 tests.

## Decisions and why
- BOOT is written, not the games partition, as the issue asks.
- Separate writer: `applySaves` only takes console-folder saves on games partitions.
- Board check: the screen (.dtb) names must match the card's. The backup records sizes, not the board: "most likely" only.
## Not done or not tested
- Screenshots: sample card, 1080px light, 640px dark. Result text not shown. No UI tests.
- Fresh-start undo is a module reload, not a real restart.
- Card removal tested at four steps (copy, first file, record).
- Not tested on Windows or with symbolic links.
## If this breaks, look at
- Refusals: `planBootRestore`, first `checkBackup` check.
- Wrong bytes: `writeReplacing` read-back in changes.ts.
- Undo not finding the record: `findRecord` in changes.ts.
