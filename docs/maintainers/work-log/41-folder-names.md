# 41: Folder names from the console table

**What it does.** The app reads `data/consoles.json`, one entry per card folder, with a name, game file types and two flags (`arcade`, `noUnpack`). It lists the card's known folders with their names and game counts (`scanCardFolders` in `src/core/scan.ts`). Unknown folders are listed as "Unknown" and never read. A card with no known games folder gets one sentence.

**Files.** `data/consoles.json`, `src/core/consoles.ts`, `src/core/listing.ts` (nested folders), `src/core/scan.ts` (the folder list), `src/core/archives.ts` and `src/core/arcade-sets.ts` (flags only, no own lists), `src/core/changes.ts` (moves refuse arcade folders), `docs/adding-a-console.md`, tests in `test/consoles.test.ts` and `test/unpack-games.test.ts`.

**Decisions.**
- The table is checked against two public lists, by the folder's path, not its name: dArkOS `es_systems.cfg.rk3326` (commit e15a55d) and ArkOS `es_systems.cfg` in folder 12162020 (commit dedf427). dArkOS gave one missing game folder, `pico-8/carts`. ArkOS added nothing. Noted once in the data file's `$comment`.
- No type was removed. Entries no source lists (`carts`) are kept.
- The old list of "never unpack" folders in `archives.ts` was removed. The flags are the only source now. `neogeocd` got `noUnpack` to keep its old behaviour.
- `planMoveToFolder` refuses to move a game into or out of an arcade folder. Arcade sets need their parent and BIOS files beside them.
- Rename, numbering and arcade-set checks already read the flag. Patches and picture changes don't rename or unzip card games, so they have no arcade check.

**Not done or not tested.**
- No screen was changed, so no screenshot was taken.
- The handheld console menu and its boot list take single-part folder names only. `pico-8/carts` is not in them yet.
- No test on a real card or a real handheld.
- The scan works in tests with a card folder on Linux. Windows was not run.

**If this breaks, look at.** `src/core/consoles.ts` (the table reader; a bad entry is skipped silently), `src/core/listing.ts` `cardFolderFor` (nested folder match), `src/core/scan.ts` `scanCardFolders` (the rows and the one sentence), and `src/core/archives.ts` `unpackableConsole`.
