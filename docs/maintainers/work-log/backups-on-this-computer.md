# Backups on this computer (page)

## What it does
A page under "No card needed" in the sidebar. It lists every remembered card (My cards) that has a backup or kept saves on this computer: the card's name, when it was last backed up, how many backups, their size, which are incomplete, and how many saves are kept. Each backup has "Check this backup" (the existing check, with progress and Stop). Each card has "Open folder" and one line on how to get a backup back. Nothing on the page deletes or writes.

## Files
- `src/core/kept-backups.ts`: `groupKept` (rows from backups, saves and remembered cards), the words. No Node code: the window reads it.
- `src/main/kept-backups.ts`: the reading, from the disk: every backup and saves folder. Computes the sizes hash and passes the facts to the grouping.
- `src/main/index.ts`: `kept:list`, `kept:check`, `kept:open`.
- `src/preload/index.ts`: the three calls.
- `src/core/backup.ts`: `listBackupsStatus`, so an unreadable folder is not shown as "no backups". `listBackups` keeps its old result.
- `src/core/my-cards.ts`: `loadCards(dir, { moveDamaged: false })`, a read that never moves a record.
- `src/core/save-vault.ts`: `keptSavesFor`, the kept-saves lookup by key, reading the index without repairing it.
- `src/renderer/src/KeptBackups.tsx`, `kept-backups.css`, `useChecks.ts` (a kept mode: same progress and Stop), `App.tsx` (sidebar entry, `openPage('kept-backups')`, hides the start page).
- `data/help/kept-backups.json`, `docs/guide/kept-backups.md`, `scripts/build-guide.mjs`, `test/guide-links.test.ts` (48 pages).
- `test/kept-backups.test.ts`, and the channel list in `test/card-writers.test.ts`.

## Decisions and why
- The window is given a record id and a backup's number in its card's list (newest first), never a name or path. The main process checks both.
- Backups made by this version carry the card key (`cardKey` in the manifest; older readers ignore it). Older backups carry sizes only: cards of one size share them, shown once in a "One of these cards" row.
- A card not in My cards gets its own row, named from its backup's manifest.
- A saves folder or the backup folder that can't be read is said on the page, and the other cards still show.
- Check records are saved by backup name, the same file the Backup page uses.
- Settings' "Back to the start" goes to the start page, as its label says. It does not return to this page.
- Put-back, pressed on the sample card: the ledger says "1 file changed"; the bytes on disk were not checked.

## Not done or not tested
- "Open folder" was not pressed in the walk (it opens a system window).
- Stop, the incomplete-backup line, the unreadable-folder sentence and the empty page were tested in unit tests only, not pressed in the app.
- Keyboard-only walk not done. Nothing tried on a real handheld.
- Put-back is described in words only; it was not run from this page.

## If this breaks, look at
- Blank window: a Node-only import reached `src/core/kept-backups.ts` (it must stay free of `node:` and hashing).
- A card missing from the list: `keptReport` in `src/main/kept-backups.ts` (records, backup matching by card size, saves key).
