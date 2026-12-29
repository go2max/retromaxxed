# Issue 135: card health history

## What it does
- Keeps one history file per card on this computer. It stores each finished speed test (#9), real-size test (#132), file system check (#72) and any read or verify error, with the date and the reader's bus name when the computer gave one.
- Shows a line chart of write speed over time, and a table with the same numbers for screen readers.
- Warns at once on a read or verify error, with a "Go to Backup" button, even while a question is waiting. Warns about slowdown only when the last three write speeds are all more than a third below the card's middle value.
- Asks "Is this the card you called ...?" when the name is new or a result doesn't fit. One answer covers every waiting result with that name.
- "This is a different card" moves the card's latest result to a new card with the same name.
- Name a card; delete only its history file (after a second click).

## Files
- `src/core/card-health.ts`: rules, file format, cap, safe write, held results, per-card queue, set-aside of damaged files.
- `src/main/tools/card-health.ts`: the window's actions and the three recording helpers.
- `src/main/tools/card-speed.ts`, `card-errors.ts`, `card-capacity.ts`: one call each, after the test finishes. The tests are unchanged.
- `src/renderer/src/tools/card-health/tool.tsx` and `tool.css`: the screen.
- `src/renderer/src/Report.tsx`: listens for one event so the Backup button can switch tabs.
- `test/card-health.test.ts`: 36 tests.

## Decisions and why
- Identity: the fingerprint from `fingerprintOf` (same key as the Saves vault). `Drive` and `Partition` hold no volume serial or card ID: the only other data is the reader's name, which is often the reader's name and not the card's. So the drive name is the only identity beyond size. A card is saved as now, but the screen always says which card a result went to, and "This is a different card" splits it off. This is a real limit: two same-size cards in one reader can share a history until the person splits them.
- Held results: a list, at most 50. When full, the oldest non-error goes first; errors are never dropped. Damaged held file: set aside under a dated name and reported; the status never throws.
- Writes for one card run one at a time (a small queue per card). A crash between writing the card file and clearing the held list can show a result twice; it can't lose one.
- Capacity: only read errors and damaged data are errors. Size faults (cut-off, wrap) are recorded plainly without the warning. Stopped, not-finished and couldn't-check runs never reach the recorder.
- Files are JSON, one per card, written to a temporary file, flushed, then renamed. A full disk leaves the old file whole.
- Over 500 lines, the oldest results fold into monthly summaries with counts, error counts and a median. A month with an error says so.
- Clock backwards: lines have a sequence number; order follows it; a line dated earlier than the one before is marked.

## Not done or not tested
- Clone to a new card (#78) and listing card contents (#139) are not in this change; the screen says so.
- Real card readers, real Windows and macOS runs, and a keyboard-only pass in the real app were not done.
- The capacity recorder is covered only through the mapping function, not the electron tool.
- A crash between the two writes in an answer can duplicate results (never lose them).

## If this breaks, look at
- `identify`, `addResult` and `splitLatest` in `src/core/card-health.ts`: cards mixed up, or asked about too often.
- `holdLine` and `parsePending`: held results dropped or a question that never clears.
- `warningsFor` and `SLOW_SHARE`: warnings too loud or too quiet.
- `capacityOutcome`: a size fault that starts warning.
