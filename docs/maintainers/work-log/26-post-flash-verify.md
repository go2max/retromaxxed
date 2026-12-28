# 26: Post-flash block verification, with a skip that is recorded

## What it does
After a card is written, the app reads the card back and compares it with the image. A good card says "checked" with the number of bytes compared. A bad block fails the write and says where it differs. The user can skip the read-back. A skipped write is written to the history as "Not checked", never as done or verified.

## Files
- `src/core/flash/write.ts`: new `verify` option (default on). With it off, no read happens at all. The result says `checked: false`.
- `src/core/move-types.ts`: the `done` outcome now carries `checked`.
- `src/core/flash/job.ts`: the job file has a `verify` flag, checked as a boolean. It is part of the digest.
- `src/core/flash/index.ts`, `src/core/flash/helper-run.ts`: pass the flag to the helper, and back. A "checked" answer counts only if the request asked for a check.
- `src/main/move.ts`: the write handler takes a skip flag. The history entry uses the result "not-checked" and the words in NOT_CHECKED_REASON.
- `src/core/ledger.ts`: new result "Not checked".
- `src/renderer/src/move/StepWrite.tsx`, `text.ts`, `useMove.ts`, `src/preload/index.ts`: a "Skip the check after writing" box with a warning. Success text gives the byte count.

## Decisions
- The skip is a flag in the job, not a second write path. The same write order runs, so the first-MB-last rule still holds.
- The skip is off unless ticked. Only an explicit `true` skips.
- A card removed during the write still reports "not verified" and never success.

## Not done or not tested
- No screenshot of the new box. The app was not run.
- The history line is written by code, but no unit test reads the history.
- Speed and true capacity are not covered (#9). Download checks are not covered (#24).

## If this breaks, look at
- `writeImage` in `src/core/flash/write.ts`: the `if (verify)` blocks in steps 4 and 6.
- A success shown as "not checked" by mistake: check `checked` in `startFlash` in `src/core/flash/index.ts`.
- A job refused with "bad verify flag": the app and the helper must be the same version.
