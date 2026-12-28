# 20 · Put saves back from a backup

## What it does
In the Backup tab, each earlier backup has a "Put saves back" button. It shows what would change, with a tick box per save.
Pressing the button writes only the ticked saves onto the card. Before anything is written, the card's current saves are
kept in the computer's copies, so each change can be undone from History.

- The whole backup is checked first. A damaged or unlisted backup is refused and nothing is read for writing.
- A save the card changed after the backup was made is unticked and says so.
- Only saves are restored. Start-up files (dtb, boot.ini), BIOS files and settings are left out.
- Files are added or replaced. A file on the card that the backup doesn't have is left alone.

## Files
- `src/core/backup-restore.ts`: the preview and the apply. Reuses `applySaves` (changes.ts), `keepSaves` and `vaultIndexOf`
  (save-vault.ts), `readSaves` and `groupOf`/`keyOf` (save-list.ts), `saveRefusal` (changes.ts).
- `src/core/backup.ts`: new `readBackupFiles`. Reads only the listed files, checks each against the manifest's size and SHA-256.
- `src/main/saves.ts`: IPC `backuprestore:plan` and `backuprestore:apply`. The window sends the backup's listed name,
  a preview id and save keys. Never paths.
- `src/preload/saves-api.ts`: the two bridge functions.
- `src/renderer/src/BackupRestore.tsx` (new panel) and `src/renderer/src/Backup.tsx` (button, panel placement).
- `test/backup-restore.test.ts`: 11 tests.

## Decisions and why
- Saves only. `applySaves` writes saves; there is no safe, undoable way to write dtb or boot.ini yet, so they wait.
- BIOS and settings are left out for the same reason, as the issue asks.
- Only add and replace, never remove. Removing a file is harder to see and to undo than replacing one.
- The apply takes ticked keys only. The window cannot add saves the preview didn't show.
- A save whose current copy isn't in the vault after the keep step is skipped, as the Saves tab does.

## Not done or not tested
- Board and partition sizes: backups don't record them, so the restore can't warn about a different card. The preview
  says so in a note. Adding them to the manifest would change the backup format, which this issue doesn't do.
- Screenshot showed the panel in light (1080px) and dark (640px). The sample card's saves were all unchanged, so no
  ticked row was seen on screen.

## If this breaks, look at
- "Put saves back" refuses everything: `planBackupRestore` in backup-restore.ts, the first `checkBackup` status check.
- Wrong file gets written: the `saves/<label>/<folder>/...` split in `savePathParts`, and the `previousSha` comparison
  in `applyBackupRestore`.
- Panel shows nothing: the `backuprestore:plan` handler in main/saves.ts and the panel in BackupRestore.tsx.
