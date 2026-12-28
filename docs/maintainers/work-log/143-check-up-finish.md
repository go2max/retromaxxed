# 143 New Device Check-Up: finish

## What it does
One guided pass over a card, ending in a short report. It reads the chip, board, screen files, system name,
partitions, games, saves and free space. It makes a backup on this computer and checks that backup with the
#19 check. It offers the quick card test (#9) after the person agrees. It points to the card size test (#132)
without running it. Buttons, screen and sound are a short list the person ticks as their own answers.
The saved report goes through `cleanLines`.

## Files
- `src/core/check-up.ts`, `src/core/check-up-types.ts`: the steps, verdicts and report text.
- `src/main/tools/check-up.ts`: the backup action, the quick test hand-off, and this check's results in memory.
- `src/renderer/src/tools/check-up/tool.tsx` and `check-up.css`: the screen.
- `test/check-up.test.ts`: the tests.

## Decisions and why
- The quick test is not copied. The check-up calls the card-speed tool's own preview and start, so its
  preview token, the person's agreement and its clean-up all apply here too.
- The backup is the Backup tab's own `createBackup`, so it also saves BIOS files and settings, as that tab does.
  Only a backup that the #19 check calls good is "Fine".
- What this check made (backup, quick test) is kept in memory for one card folder. "Start the check" clears it.
- The system name comes from the #248 markers. No marker means "Unknown". The old layout guess is gone.
- A card for another chip puts its warning at the top. Failed or damaged backups go to the top too.
- System version and full image stay "Not available yet": nothing for them is built.
- The card size test writes over the card, so the check only points to it.

## Not done or not tested
- A real quick test on a real card. The sample card is refused by design, so only the preview and refusal are
  tested here. The write and clean-up rely on the card-speed tests.
- Pulling the card out during the backup or the quick test: their own tools handle it; not tried with a card here.
- Saving through the native file dialog is not automated.
- No undo is needed: the check changes nothing on the card, and the test file is removed.
- Full image, version and the handheld's buttons, screen and sound are not built here.

## If this breaks, look at
- `src/core/check-up.ts`: `backupStep`, `madeBackupStep`, `speedStep`, `systemStep` and `reportText`.
- `src/main/tools/check-up.ts`: `summarise` (the quick test's result) and `session`.
- `src/renderer/src/tools/check-up/tool.tsx`: the busy and problem handling around the buttons.
