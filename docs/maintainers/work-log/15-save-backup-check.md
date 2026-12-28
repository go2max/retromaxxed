# 15 Save backup check

## What it does
Proves that the backup, the Saves tab and the save vault find the same saves, for every save and state kind, in every
place a save can sit on the games partitions. Fixes the gaps found while doing it.

## Files
- `data/save-types.json`: now also holds the memory-card extensions, the save-state patterns and the PSP save folders.
- `src/core/saves.ts`: one place for the kind of a save (`saveKindOf`) and the PSP folders (`PSP_SAVE_FOLDERS`).
- `src/core/save-list.ts`, `src/core/backup.ts`, `src/core/changes.ts`: use those instead of their own copies.
- `src/core/save-vault.ts`: a saved record in a folder the app doesn't know is kept (was dropped).
- `src/core/backup.ts`: one line on the plan saying saves on the Linux partition can't be read here.
- `test/save-kinds.test.ts` (new), `test/backup.test.ts` (one read-error test, read mock for small files).

## Decisions
- Vault gap: an index record was dropped when its folder wasn't a known console (bios, unknown or emulator folders).
  Dropping it lost that save's versions from the index. Now only a plain folder name is checked.
- The PSP folder names and the kind rules were copied in four files. They now come from `data/save-types.json`.
- Standalone emulators: only ArkOS's FAQ was opened. It says saves and states sit in each system's content folder.
  No other emulator's folder was checked, so none was added. PSP folders are as in the brief, not from source opened here.

## Not done or not tested
- Full disk: the backup ends as "failed, disk full" with no zip. It does not list which files were not copied.
- Unknown standalone folders (DraStic, Mupen64Plus, Flycast, DuckStation, ScummVM, OpenBOR, PICO-8): unknown, left out.
- `savestates` folders (used by bring-over) are not saves to the backup unless a file has a save name.
- Real card not tested. Windows not run here.

## If this breaks, look at
- `saveKindOf` and `isSaveFileName` in `src/core/saves.ts`, and `data/save-types.json`.
- `validFolder` in `src/core/save-vault.ts`, when a vault index record goes missing after a save.
