# Work log: #215 Saves tab (PR #218)

## What it does
A Saves tab after Games. It lists every save on the card by game and console, copies changed saves to this computer when a card is plugged in (on by default, with a switch), keeps earlier versions with dates, says when saves that were on the card last time are gone or empty, and puts a save back after a preview. Each put-back is in History (with Undo) and in the repair ledger.

## Files
- `src/core/save-list.ts`: reads saves. Shares `collectGameFiles` in `src/core/backup.ts`, so the backup and the tab agree.
- `src/core/save-vault.ts`: the computer's copies (objects by hash, index, previous index, version records, damaged folder).
- `src/core/save-restore.ts`: preview and apply, one change per games partition.
- `src/core/saves-view.ts`: what the tab shows. `src/core/changes.ts`: `applySaves`, `saveRefusal`, record kind `saves`.
- `src/main/saves.ts`, `src/preload/saves-api.ts`, `src/renderer/src/Saves.tsx`, `useSaves.ts`.

## Decisions and why
- Card identity is the card's size and its partitions' sizes, sorted. Names and labels change (readers rename, the app relabels), so they are left out. Two cards of one layout share copies; nothing is removed or put back by itself.
- A save is the folder directly under any `SAVEDATA` in a `psp` console folder (ArkOS keeps it at `psp/ppsspp/PSP/SAVEDATA`). Title from PARAM.SFO.
- Keeping copies does not take the busy flag. It stops before each save when another job holds the flag or a flash runs. Every index read and write is under one lock per card folder.
- A put-back keeps the card's current save in the vault first, then writes. A failure after a file was replaced keeps the record, so Undo still works.
- Limits: 64 MB per save file (bigger ones are "too big to keep here"); 256 MB per put-back in memory.
- "I removed these on purpose" sets a flag in the index. Copies stay.
- Index fields the app doesn't know are kept on rewrite; `about` is reserved for #216. A newer `format` is read, never written over.

## Not done
- Real card or handheld; Windows and macOS runs. Saves over 256 MB are still counted as unreadable.
- Two cards of one layout are not told apart in the tab beyond a note.
- Sharing saves (#216).

## Tested
- Suites: save-list, save-vault, saves-restore, saves-review, saves-kill (100 kills), changes, backup, ledger, first-start. Typecheck and build.
- Breaks confirmed to fail a test: PSP grouping at top level only; record dropped after a late failure; incremental `seen` with no stop guard; name in the fingerprint.
- Real app on the sample card: keep, missing, put back, Undo, dismissal, PSP save with title, light full width and dark at 640 px (screenshots in the work folder, not committed).

## If this breaks, look at
- Grouping and titles: `groupOf` and `readSfoTitle` in `save-list.ts`.
- Vault reads/writes and locks: `locked`, `loadIndex`, `writeIndex` in `save-vault.ts`.
- Put-back failures: `runApplySaves`, `everyFileUnchanged` in `changes.ts`; `applyRestore` in `save-restore.ts`.
- Missing list wrong: `vaultSummary` and `keepSaves` (the `seen` set and the stop check).
- Card identity: `fingerprintOf` in `save-vault.ts`.
