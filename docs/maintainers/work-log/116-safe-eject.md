# 116: Safe eject and interrupted-write recovery

## What it does
- The Overview says "A change stopped partway. History can finish putting it back." with a link to History, when a
  change's record on the card says it stopped. It never acts by itself.
- The Overview also says when a history record can't be read, and how many. Such records are no longer dropped silently.
- Eject is refused with a reason while another change is writing to the card ("Nothing was ejected").
- Eject on macOS and Linux checks the mount table again after the system reports success, before it says "Safe to take the card out".
- A kill during an unpack no longer leaves a record that can't be read, and undo removes what the kill left behind.

## Files
- `src/core/changes.ts`: `readChanges` (counts unreadable records), `checkChanges`, unpack records list `planned`
  files before the first byte, undo removes unrecorded planned files and stale temporary copies.
- `src/core/eject.ts`: mount-table check after `diskutil eject` (macOS); `lsblk` check after the unmounts (Linux).
- `src/core/types.ts`: `EjectOutcome` gets `busy`; `ChangeCheck` type.
- `src/main/index.ts`, `src/preload/index.ts`: `changes:check`; eject returns `busy` while a job runs.
- `src/renderer/src/Report.tsx`, `src/renderer/src/useCardActions.ts`: the Overview notes and the busy message.
- Tests: `test/eject.test.ts` (updated expectations, new cases), `test/change-recovery.test.ts`,
  `test/change-kill.test.ts` with `test/change-kill-harness.ts` and `test/change-kill-shared.ts` (one test per kind:
  archive, files, edit, add, unpack).

## Decisions
- Records already live in each card's own `.rk3326-studio/history`, so a copied card keeps its own records. Tested.
- An unpack's file is removed by undo only if its size and CRC-32 match what the change was writing. Anything else is left alone.
- The Overview check is skipped while a change runs (its record is "running" on purpose).
- Saves and renames already had kill tests (`saves-kill.test.ts`, `rename-change.test.ts`); not changed.

## Not done or not tested
- Eject busy refusal and the Overview notes are checked by reading the code and the app screenshot, not by a test.
- The kill tests use random timing, not fixed steps. They run 20 kills per kind (about 6 s each).
- Stopping the computer from sleeping during long writes: not done.
- Real cards and real eject were not tried (no card here; the eject runner is faked in tests).

## If this breaks, look at
- The Overview note: `useChangeCheck` in `src/renderer/src/Report.tsx`, and `checkChanges` in `src/core/changes.ts`.
- Eject saying "failed" after a real unmount: the mount check in `src/core/eject.ts`. `mount` output format may differ.
- A record that History can't read: `parseRecord` and `validatePlanned` in `src/core/changes.ts`.
