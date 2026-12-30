# 357: Save room, store cartridge games as .zip when added

**Done here: part 1 only** ("Save room: store as .zip" on the add-games screen). Part 2, "Let these games rest", is not built.

## What it does
On "Add games from this computer", a console whose cartridge games its own list accepts as .zip gets a
"Store … as .zip" tick. A ticked game is zipped on the computer (one entry, same name as the game file, so the
emulator and its saves still match the stem), unpacked again and compared byte by byte with the original. Only
then does it count. A zip that saves less than 10 % stays as the original file. The copy goes through the usual
streamed copy in `changes.ts`, which reads the card back by size, CRC-32 and SHA-256, and is one change for Undo.
The screen shows the measured saving per console, not a promise.

## Files
- `src/core/game-save-zip.ts`: the rules (which files, names, the 10 % rule), zip writing, the byte check, plan totals.
- `src/main/tools/game-importer.ts`: `zipFolders` argument on plan and copy; zips made once per choose, in a folder
  under the computer's temp folder that is removed when the choose ends.
- `src/renderer/src/tools/game-importer/tool.tsx` and `tool.css`: the "Save room" block and per-file lines.
- `test/game-save-zip.test.ts`, `test/game-importer-tool.test.ts` (new "Save room" cases).

## Decisions
- Eligible = console's `extensions` in `data/consoles.json` has `.zip` (that file already cites es_systems.cfg with
  a commit), the file ending is in `INNER_ENDINGS` from `game-zip.ts`, and it is not `.bin`. So discs, PSP,
  arcade and program folders never qualify. Megadrive `.bin` is skipped because it can be a Sega CD track.
- A zip whose name is already on the card keeps the original, with the reason shown.
- The 10 % rule and the 256 MB cap are kept in one place (`ZIP_MAX_SHARE`, `ZIP_MAX_SOURCE_BYTES`).

## Not done or not tested
- Not run in the real app: the add-games file picker is a native dialog that the screenshot script cannot drive.
  The screen block has not been looked at.
- Not tested on a handheld: whether each emulator starts a zipped game and finds its saves. Issue #305 covers that.
- Pulled card and cancel: tested in `test/save-room-pull.test.ts`. A temporary copy a pull leaves is cleared by the next streamed write of the same name (`removeStaleTemps` in `changes.ts`), tested there too.

## If this breaks, look at
`makeCheckedZip` and `checkZipAgainst` in `game-save-zip.ts` (a zip that is accepted must unpack to the same bytes),
then `makeZips` and `replan` in `game-importer.ts` (ticks, measured numbers and the copy's signature check).
