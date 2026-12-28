# 46 · Broken file quarantine (check and set aside)

## What it does
The handheld's game check now says which problems are certainly broken and which only look odd.
If the card keeps failing to read, the check stops and offers nothing to set aside.
Set-aside moves the files into the card's archive folder, and Undo puts them back.

## Files
- `src/core/game-check.ts`: `sure` flag per problem; read-error stop (`CARD_FAULT_READ_ERRORS`, 3); strips set-aside fixes when the card looks faulty; sheet read errors are no longer treated as "no problem".
- `src/core/listing.ts`: files the card will not give a size for are counted (`unreadableFiles`) and noted, instead of vanishing silently.
- `src/core/check-up.ts`: fills in the new listing field.
- `src/core/handheld-types.ts`: `GameProblem.sure`, `GameCheckReport.cardFault`.
- `src/renderer/src/handheld/ProblemsList.tsx`: shows "Certainly broken" or "Looks odd. Not certain." on each row.
- `test/game-quarantine.test.ts`: new tests. A wrapper makes names with "bad-read" fail like a dying card.

## Decisions and why
- "Certainly broken" = 0 bytes, a damaged zip or 7z, a sheet whose file is missing, or a header that says it is not a game. All-zero files stay "looks odd" because a copy can be all zeros on purpose.
- A read error never becomes "empty" or "fine". Three read errors (from the listing or the checks) stop the check. Good games can look broken on a failing card, so nothing is set aside then.
- Set-aside uses the existing `planArchive` and `applyPlan`, so History undo is unchanged.
- The listing used to drop a file whose size it could not read. It now counts it. Other tools still see the same games list.

## Not done or not tested
- No screenshot was taken at 640px. The change is one muted line.
- Not tested on a real failing card. The tests fake EIO errors.
- Problems are not ticked by default in the handheld list. The list has no ticks, only per-row buttons.
- Checksum verification (`game-verify.ts`) is not changed. It has its own unreadable status.

## If this breaks, look at
- Problems not marked sure: the `sure = true` lines in `inspect()` in `game-check.ts`.
- Set-aside offered on a faulty card: the `cardFault` block after the pool in `checkGamesWithStats`.
- "couldn't be read" notes missing: `withSizes()` in `listing.ts`.
