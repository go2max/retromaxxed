# Issue 135: card health history

## What it does
- Keeps one history file per card on this computer. It stores each finished speed test (#9), real-size test (#132), file system check (#72) and any read or verify error, with the date and the reader's bus name when the computer gave one.
- Shows a line chart of write speed over time, and a table with the same numbers for screen readers.
- Warns at once on a read or verify error, with a "Go to Backup" button. Warns about slowdown only when the last three write speeds are all more than a third below the card's middle value. One slow result never warns.
- Lets the person name a card, delete that card's history (after a second click), and asks "Is this the card you called ...?" when the name is new or a result doesn't fit.

## Files
- `src/core/card-health.ts`: the rules, the file format, the cap, the safe write, the set-aside of damaged files.
- `src/main/tools/card-health.ts`: the window's actions, and the three recording helpers.
- `src/main/tools/card-speed.ts`, `card-errors.ts`, `card-capacity.ts`: one call each, after the test has finished. The tests themselves are unchanged.
- `src/renderer/src/tools/card-health/tool.tsx` and `tool.css`: the screen.
- `src/renderer/src/Report.tsx`: listens for one event so the Backup button can switch tabs.
- `test/card-health.test.ts`: 27 tests.

## Decisions and why
- Fingerprint from `fingerprintOf` in save-vault.ts, the same key the Saves vault uses. Cards of one model share it, so identity comes from the drive name as well. The app asks once; the answer is remembered by adding the name to that card.
- A result that is far from the card's middle write speed (more than 3 times away) is held and the app asks, rather than saving it. The held result sits in a small pending file until the person answers.
- Files are JSON with one history file per card. A file that can't be parsed is renamed with a dated name, never deleted. A file that can't be read at all is reported as unreadable, never as empty.
- Writes go to a temporary file, are flushed, then renamed over the old one. A full disk leaves the old file whole and says so.
- Over 500 lines, the oldest results are folded into monthly summaries. Summaries keep counts and a median, not every value.
- Clock backwards: each line has a sequence number. Order follows that, and a line that is dated earlier than the one before is marked "clock went back".
- Stored in the app's data folder, not on the card, so nothing is written to the card.

## Not done or not tested
- Clone to a new card (#78) and the file-naming and listing work (#139) are not in this change. The screen says so.
- Real card readers were not used. The tests use an in-memory store and a temporary folder.
- Real Windows was not run. The store builds its path with "/" and never joins card paths.
- The 640px and 1080px screenshots use made-up history on the sample card.
- Merging two records by hand is not offered; the answer is always "same card" or "different card".

## If this breaks, look at
- `warningsFor` and `SLOW_SHARE` in `src/core/card-health.ts` for warnings that are too loud or too quiet.
- `identify` and `answerPending` for cards being mixed up or asked about again.
- `loadCard` for history files being set aside when they should not be.
- The `recordSpeedOutcome`, `recordCheckResult` and `recordCapacityJudgement` calls in the three test tools, if a result is missing from the history.
