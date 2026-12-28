# 16: BIOS folder in the backup

## What it does
- The Backup tab copies every file under the card's `bios` folder into the backup zip, with its SHA-256 in the manifest. This was already there.
- Now the Backup tab says how many BIOS files a card has, and a note appears when the `bios` folder is missing or empty.
- Each earlier backup in the list shows how many BIOS files it holds and their total size. If its manifest can't be read, the row says "couldn't be read", not zero.

## Which files
- `src/core/backup.ts`: `biosTotals()` reads one backup's manifest and counts `bios/` entries. Plan note for no BIOS files.
- `src/core/types.ts`: `BiosTotals`, and an optional `bios` field on `BackupSummary`.
- `src/main/index.ts`: the `backup:list` handler fills in `bios` for each listed backup.
- `src/renderer/src/Backup.tsx`: one muted line per earlier backup.
- `test/backup.test.ts`: four tests in a new "BIOS files" block, and the existing no-saves note test now expects the BIOS note.

## Decisions
- Counts come from the manifest, not by opening every file in the zip, so the list stays quick.
- The note says only that no BIOS files were found. It does not say none will be backed up, because an unreadable `bios` folder also gives zero and the "some folders couldn't be read" note covers that case.
- "Move to a new system" already says BIOS files are copied and that the folder is the safe copy. No text was changed there.
- Nothing about BIOS files is linked or shared. Checking whether required BIOS files are present is #49, not done here.

## Not done or not tested
- No screenshot of the Backup tab was taken, so the new line's look has not been checked by eye.
- The earlier-backups list reads one manifest per backup each time it loads. With many large backups this could be slow. Not measured.

## If this breaks, look at
- The BIOS line missing or wrong: `biosLine()` in `src/renderer/src/Backup.tsx`, and `biosTotals()` in `src/core/backup.ts`.
- Counts that don't match the plan: the `startsWith('bios/')` filter in `biosTotals()`.
- Tests: `test/backup.test.ts`, "BIOS files: the plan note and the earlier-backups list".
