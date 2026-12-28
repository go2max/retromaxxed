# 19: Verify earlier backups

## What it does
Each backup on the Backup tab has a Verify button, and there is a Verify all button. A check re-reads
the zip and compares every file with the list (manifest) written inside it. Results in plain words:
intact, damaged (with the file named), missing, or no record. A Stop button ends a check between chunks.
While a check runs, a progress bar shows how much of the backup has been read. The app remembers when
each backup was last checked and what the check said.

## Files
- `src/core/backup.ts`: `checkBackup` takes options (abort signal, progress). New results: `no-record`
  (zip has no manifest) and `stopped`.
- `src/core/backup-checks.ts`: the last-check record. One JSON file in the app's data folder, written
  through a temp file and a rename. Writes are queued. A broken file reads as "no checks yet".
- `src/core/types.ts`: the two new result types and the record type.
- `src/main/index.ts`: `backup:check` (checks one listed name), `backup:check-stop`, `backup:checks`.
- `src/preload/index.ts`: the bridge functions for those.
- `src/renderer/src/useChecks.ts`, `Backup.tsx`, `styles.css`: the buttons, progress, and messages.
- `src/core/check-up.ts`: a `no-record` newest backup gets its own message.
- `test/backup.test.ts`: stop, progress, and no-record tests. One old expectation changed (see below).

## Decisions and why
- Checks no longer take the shared busy flag. A check only reads an old zip, so a new backup can run
  at the same time. One check runs at a time, tracked by its own flag.
- The window sends a name. The main process refuses any name that is not in the current list, and any
  name with a slash, backslash or NUL. The window never sends a path.
- The last-check record lives in the app's data folder, not in the backup folder. Checking must not
  change the backup or the card. Records are only saved for good, damaged and no-record results. A
  stopped check saves nothing.
- A zip with no manifest is now "no record", not "damaged". It is not shown as intact either way.
  The old test expected "damaged" for that case; it was updated.
- Progress counts bytes against the total the list promises, so it can't go past 100%.

## Not done or not tested
- Restore checking first and refusing damaged backups: this depends on #20 and is left out.
- Not looked at in the running app. The screenshot script needs a display and writes into the repo.
  The layout is untested at 640px and by keyboard.
- The IPC name check is not unit-tested (it runs inside Electron). checkBackup's own name checks are tested.
- Checking a multi-gigabyte image was not timed on a real card.

## If this breaks, look at
- The Stop button not stopping: `onChunk` in `readEntry` and the `CheckStopped` handling in
  `checkBackup` / `compareEntries` in `src/core/backup.ts`. The test "stopping half-way" catches it.
- "Last checked" missing after a restart: `src/core/backup-checks.ts` and the `backup:checks` handler.
- A check that says "Busy": `checkStop` in `src/main/index.ts` is not cleared. It is cleared in `finally`.
