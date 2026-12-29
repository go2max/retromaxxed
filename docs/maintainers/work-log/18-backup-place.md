# 18: Choose where backups and save copies are kept

## What it does
The Backup tab has a section **Where backups are kept**. The owner can choose another folder with the system's own window (for example a Dropbox, iCloud or Google Drive folder). Before first use, a warning says what a sync service will upload. Existing copies are copied to the new folder, each one checked (size and SHA-256), and only then does the setting change. Removing the old copies is a separate step the owner presses.

## Files
- `src/core/backup-place.ts`: checks a candidate folder, copies and checks the vault, removes only checked old copies. Pure functions, tested with real folders.
- `src/main/backup-place.ts`: saves the choice in the app's data folder (`backup-place.json`), opens the folder window, IPC for the window. Paths stay here.
- `src/main/index.ts`: `vaultFor` now returns the chosen folder, or nothing while it is not ready. `backup:create` looks at the folder first.
- `src/renderer/src/BackupPlace.tsx`, `Backup.tsx`: the panel, the warning, the move, the missing-folder choices.
- `src/preload/index.ts`, `src/core/types.ts`, `src/core/check-up*.ts`: bridge, types, two new failure reasons.
- `test/backup-place.test.ts`: 26 tests.
- Docs: `docs/run-the-app.md`, `docs/guide/copy-old-card.md`, `docs/guide/never-format.md` name the choice.

## Decisions and why
- The chosen folder is only checked and used when ready. A missing folder makes the vault `null`, so nothing is created or written there or somewhere else. The default Documents folder is still created on first use, as before.
- Refused: folders on a card or any drive the app lists, folders inside the app, links, Windows UNC paths and mounted Linux network shares, folders that can't be written, folders marked by another computer.
- Each folder gets a mark file (`rk3326-studio-place.json`) with this computer's id. A marked folder from another computer is refused. A damaged mark reads as "can't be read", not as a fresh folder.
- Copy: each file goes under a temporary name, is read back and compared, then renamed. A different file already in the new place is never overwritten. A full disk stops the copy and leaves no partial file; the old place stays in use; a later run continues.
- The old copies are removed only if the new copy is still there with the same size.
- The window gets only a short name and the free space.

## Not done or not tested
- The folder window and the warning were not run in the real app: the native picker can't be driven under xvfb. The real app was run with the default folder and with a missing chosen folder (screenshots kept in the work folder, not committed), both themes, 640 and 1080.
- Not tested: a real synced folder, a real full disk, a real network share, macOS network checks (not available from Node), Windows junction and mount behaviour on Windows.
- Moving copies is not a card change, so it does not go through `changes.ts`; the removal of old copies is not recorded in History.
- The "online only" case is simulated with a read error, not a real sync app.

## If this breaks, look at…
- A folder wrongly refused: `checkPlace` in `src/core/backup-place.ts`, and `placeRules` in `src/main/backup-place.ts`.
- Backups going nowhere: `currentVault()` and `refreshPlace()` in `src/main/backup-place.ts`; `vaultFor` in `src/main/index.ts`.
- A copy that says it didn't match: `copyVerified` in `src/core/backup-place.ts`; test "catches a copy that does not match".
