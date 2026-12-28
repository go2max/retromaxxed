# 120: Play stats from the menu's counts

## What it does
The Play tab has a new block, "Started on the menu". It shows the games the handheld's own menu has counted as started (`playcount`) and the date it last started them (`lastplayed`), read from each console's `gamelist.xml`. It does not need the handheld helper. Two lists: "Most started" and "Recently started", a console filter, and a button that saves all counted games as CSV. The block says these are starts, not time, and is kept apart from the helper's play times. The two are never added together.

## Files
- `src/core/menu-counts.ts`: types, the two lists, the plain sentences. No file access, so the window can import it.
- `src/core/menu-stats.ts`: reads the card (checks the drive first, reads each games partition, one list at a time) and builds the CSV.
- `src/main/handheld.ts`: `menustats:read` and `menustats:save` handlers. Save asks for a folder, refuses folders on the card, writes through `writeExportFile`.
- `src/preload/handheld-api.ts`: `readMenuStats`, `saveMenuStats`.
- `src/renderer/src/handheld/usePlay.ts`, `PlayTab.tsx`: state and the block.
- `test/menu-stats.test.ts`: 12 tests, including a 10,000 game case and a byte-for-byte check that the card is unchanged.

## Decisions and why
- Reads only. Nothing is written to the card, so no change record or undo is needed. The save path is a new file on the computer.
- Rows hold no paths. Titles and file names come from the card and go through `cleanText`. CSV cells use the existing `csvCell`, so formulas are made harmless.
- Both games partitions are read. Rows carry a card index (first or second), not a card name, so two cards with the same file name stay apart.
- Ignored and counted separately: future dates (more than a day ahead), dates before 2000 or not in the menu's format, damaged counts (not plain digits, negative, too large), repeated entries (same console, same path, ignoring case). A broken list is named by console and card; other consoles still show.
- A count of 0 with no date is skipped without being counted as damaged, since it means "never started".
- Games whose file is missing from the card are still listed. The menu may hide them; checking each file would mean 10,000 extra file reads.

## Not done
- Box art: not added. The Play tab does not have it yet and the app's art index was not wired in.
- Tag filter: not added. Only the console filter.
- "Launching a game increases the count": needs a real handheld. Not tested on hardware.
- Save button in the real app: the IPC path was not clicked in the window. The CSV bytes are tested; the dialog is not.
- Lists show the top 100. The CSV has every counted game.

## If this breaks, look at
- Empty or wrong dates: `parseListDate` in `src/core/last-played.ts` and the limits at the top of `src/core/menu-stats.ts`.
- A console missing from the list: `readList` and the `gamelist.xml` name match in `src/core/menu-stats.ts`.
- Counts shown on the wrong card: the `card` index in `readMenuStats`.
- The block not appearing: `MenuCounts` in `PlayTab.tsx` and the load in `usePlay.ts`.
