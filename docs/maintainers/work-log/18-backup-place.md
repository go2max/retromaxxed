# 18: Choose where backups and save copies are kept

## What it does
The Backup tab has a section **Where backups are kept**. The owner can choose another folder with the system's own window (for example a Dropbox, iCloud or Google Drive folder). Before first use, a warning says what a sync service will upload. Existing copies are copied to the new folder, each one checked (size and SHA-256), and only then does the setting change. Removing the old copies is a separate step the owner presses.

## Files
- `src/core/backup-place.ts`: checks a candidate folder, copies and checks the vault, removes only checked old copies, and `readyVault` (the check made before each use). Tested with real folders.
- `src/main/backup-place.ts`: saves the choice in the app's data folder (`backup-place.json`), opens the folder window, IPC for the window. Paths stay here.
- `src/main/index.ts`: `vaultFor` returns the chosen folder or nothing. `backup:create` looks at the folder first.
- `src/renderer/src/BackupPlace.tsx`, `Backup.tsx`, `backup-settings.css`: the panel, warning, move, missing-folder choices.
- `src/preload/index.ts`, `src/core/types.ts`, `src/core/check-up*.ts`: bridge, types, two new failure reasons.
- `test/backup-place.test.ts`: 33 tests.
- Docs: `docs/run-the-app.md`, `docs/guide/copy-old-card.md`, `docs/guide/never-format.md`.

## Decisions and why
- Drives: only partitions of removable drives (or drives whose removable flag is unknown) are refused. The system drive and internal drives are not. Anything under /media, /run/media, /mnt or /Volumes is refused whatever the drive list says.
- Links are followed to the real folder; every check runs on it; the window names the real folder.
- Overlap: a new folder inside the current one, or the current one inside the new one, is refused (compared on real paths; case ignored on Mac and Windows).
- Missing folder: `vaultFor` runs a plain existence check on every call and returns nothing when the folder is gone; it never creates the chosen folder. A full check runs at the start of each backup. Only the default Documents folder is created, as before.
- `vaultFor` stays synchronous: it has 61 callers, many of them synchronous. The existence check is the part that matters for a folder that went away.
- Mark file (`rk3326-studio-place.json`) with this computer's id; a folder marked by another computer is refused.
- Copy: each file goes under a temporary name, is read back and compared, then renamed. A different file already in the new place is never overwritten. A full disk stops the copy and leaves no partial file; a later run continues. Old copies are removed only if the new copy is still there with the same size.

## Tested
- 33 tests: refusals, link resolution, overlap both ways, drive rule with `/` and `/home` internal, removed-after-look not recreated, 3,000 odd-named files, full disk half-way and resume, corrupt copy, unreadable file, denied write, removal of old copies.
- Broke the post-copy hash check once: the corrupt-copy test failed; restored.
- Real app, stubbed folder picker only (`app.evaluate` replaces `dialog.showOpenDialog`): warning shows 29 files to copy; switch copies and checks them; "Remove the old copies" removes exactly those 29; new folder has the same 29 files plus the mark. Screenshots of the warning, the result and the removal in 1080 light/dark and 640 light/dark. Missing-folder state shown from a saved setting.

## Not done or not tested
- Not tested: a real synced folder that is offline, a real full disk, a real network share, a Mac with a real Dropbox link, Windows junctions and mounts, macOS network checks (not available from Node).
- Moving copies is not a card change, so it does not go through `changes.ts`; removing old copies is not recorded in History.
- The race between the existence check and the write (milliseconds) is not closed; `backup.ts` and `save-vault.ts` still use recursive mkdir.
- "Online only" files are simulated with a read error.

## If this breaks, look at…
- A folder wrongly refused: `checkPlace` and `forbiddenMounts` in `src/core/backup-place.ts`; `placeRules` in `src/main/backup-place.ts`.
- Backups or save copies going nowhere: `currentVault()` in `src/main/backup-place.ts`, `readyVault` in the core file.
- A copy that says it didn't match: `copyVerified`; test "catches a copy that does not match".
