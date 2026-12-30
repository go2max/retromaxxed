# Deleted files in a copy of a card (first step)

## What it does
Looks for deleted saves and games in a copy of a card (.img). Reads only. It lists each deleted file with its name (as far as known), folder, size, date, and how sure it is. Chosen files are copied to a new folder on the computer. Nothing is called "recovered" until a person has looked.

Ratings: **Likely complete** (its space is free and the card still lists where it was), **Damaged or partly overwritten** (some of its space is in use again), **Perhaps complete** (chain gone; the space for one piece is free: only if it was stored in one piece), **Unknown** (the card no longer says where it was, or the record is damaged; cannot be copied).

A card in the reader is not read. The screen says to make a full copy first, with a button to the Backup tab.

## Files
- `src/core/deleted-types.ts` (types, rating rule, limits), `deleted-exfat.ts`, `fat32-dir.ts` (the two readers), `deleted-scan.ts` (copy image partitions with `partition-table.ts`; copy out, no overwrite).
- `src/main/tools/deleted-recovery.ts`, `src/renderer/src/tools/deleted-recovery/`, `data/help/jobs-deleted-recovery.json`.
- Tests: `test/deleted-scan.test.ts`, `test/deleted-recovery-tool.test.ts`, builder `test/fat32-image.ts`.

## Decisions and why
- Copy only. The card in the reader is never opened, so no busy flag, no `checkDrive`, no `context.record` (no card change).
- "In use" comes from the exFAT allocation bitmap, or from every live file and folder chain on FAT32. A cut-short chain with a used cluster is damaged.
- FAT32 deleting usually clears the FAT chain, so most FAT32 deletions are "Unknown" and can't be copied. No guessing of layouts.
- Every partition is scanned and shown by number; none is picked by name or label.
- Copies are written to a `.part` name and linked into place, so nothing is replaced and an incomplete copy is never named as whole.
- Destination refused: the copy's folder (or inside it), and any folder on a mounted removable drive from the drive list. Fails closed if the list can't be read.

## Tested (34 tests pass; house tests pass)
- Deleted save with chain kept: copies back byte for byte (exFAT, FAT32); one run (no FAT chain): same.
- Overwritten after delete: damaged (exFAT, FAT32). Chain cleared: one free cluster likely; several free perhaps (copyable); a file in two pieces never likely; one cluster in use damaged.
- Bad checksum, bitmap that loops, chain that loops, size bigger than the card: unknown or plain note, no hang.
- Folder deleted or unreadable, empty entries counted, 10,000 deleted files all listed. Copy identical (SHA-256) before and after.
- Real `mkfs.exfat` and `mkfs.vfat -F 32` images: nothing deleted.
- Tool: no computer path in replies; save to a new folder with a note; copy's folder and bad ids refused. Removing the type-restore step fails 4 tests.
- Real app (xvfb, built app): scan, tick, save into a new folder outside the copy; light 1080 and dark 640, no sideways scroll.

## Not done / not tested
- Deleted folders are counted, not looked inside. No search by file content.
- Card in the reader: not scanned; the copy must come first.
- Test copies have no timestamps, so dates were checked in unit tests only.
- Only the last look is kept. No real handheld or damaged card was used.

## If this breaks, look at
`src/core/deleted-exfat.ts` (the type-restore and checksum step; the bitmap read), `src/core/fat32-dir.ts` (`chainOf` and the rating inputs), `src/core/deleted-types.ts` (`rate`), `src/core/deleted-scan.ts` (`copyDeleted`, `destinationProblem`).
