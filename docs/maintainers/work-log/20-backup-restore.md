# 20 · Put saves back from a backup

## What it does
In the Backup tab, each earlier backup has a "Put saves back" button. It shows what would change, with a tick box per
save. Only the ticked saves are written. Before anything is written, the card's current saves are kept in the
computer's copies, so each change can be undone from History.

- The whole backup is checked first. A damaged or unlisted backup is refused before anything is read for writing.
- Saves from an old games partition go to the card's one games partition, and the preview says so. With several
  partitions and different names, the person picks by number. Anything not planned is counted and named.
- A save the card changed after the backup was made is unticked and says so.
- Refused with a reason: an empty save, a console folder or partition that couldn't be read, a file that is on the
  card but wasn't listed, two backup partitions holding the same save.
- Only saves are restored (no dtb, boot.ini, BIOS or settings). Files are added or replaced, never removed.

## Files
- `src/core/backup-restore.ts`: preview and apply. Reuses `applySaves` (changes.ts), `keepSaves` and `vaultIndexOf`
  (save-vault.ts), `readSaves`, `groupOf`, `keyOf` (save-list.ts), `saveRefusal` (changes.ts).
- `src/core/backup.ts`: `readBackupFiles`. Reads only the listed files, checking each against the manifest's size and SHA-256.
- `src/main/saves.ts`, `src/preload/saves-api.ts`: `backuprestore:plan` and `backuprestore:apply`. The window sends a
  listed name, a preview id, save keys and partition choice numbers. Never paths.
- `src/renderer/src/BackupRestore.tsx` (panel), `Backup.tsx` (button). `test/backup-restore.test.ts`: 22 tests.

## Decisions and why
- Saves only: `applySaves` writes saves. dtb and boot.ini have no safe, undoable writer yet.
- Add or replace, never remove, so nothing on the card disappears without a copy.
- Choices are numbers. Save keys use the card's partition name, as the Saves tab does.
- A file that exists but readSaves doesn't list is refused, at preview and again at apply.

## Not done or not tested
- Board and partition sizes: backups don't record them. A note says so. Adding them would change the backup format.
- Only EASYROMS and EEROMS are games partition names in the code, so "ROMS2" can't be tested as a real partition. The
  mapping test uses a backup whose manifest says ROMS2.
- Screenshots: sample card, light 1080px (ticked row shown) and dark 640px. The newer row was checked in text only.
  No renamed-card screenshot: the sample card can't be renamed.

## If this breaks, look at
- Everything refused: `planBackupRestore`, the first `checkBackup` check.
- Saves going to the wrong partition: `mapTo` in backup-restore.ts.
- A file overwritten: the `lstat` check in `planBackupRestore` and `applyBackupRestore`.
