# 210: Clear Mac leftover files when a card is ejected

Refs #210 (one part of it: "No `._*` files remain on the games partition after the app ejects the card").

## What it does
- Deletes `._*` and `.DS_Store` files that pass the existing Mac marker checks, plus this app's own unfinished `*.rk3326-tmp` files that are over an hour old. Only on the games partition.
- Runs before Eject, inside the same busy flag, when the person chose "always". Also runs once when the Overview opens, if the choice is "always".
- On the Overview, asks once, calmly, when files are found. Before a yes, the card is only looked at.
- Writes one ledger line with the count. Nothing is in History as undoable.

## Files
- `src/core/card-sweep.ts`: the clean (`sweepCard`), with the 10 second limit and the rechecks.
- `src/core/cleanup-choice.ts`: the saved choice (`card-cleanup.json` in the app data folder). Damaged means ask.
- `src/core/mac-leftovers.ts`: files now carry a device and inode identity; optional temp-file list; quick mode; Windows system folders skipped.
- `src/core/eject.ts`: `ejectDrive` takes an optional `beforeUnmount` step. Its errors never stop the eject.
- `src/core/portmaster-install.ts`: passes the identity (required now).
- `src/main/index.ts`: clean IPC calls, and the eject hook.
- `src/renderer/src/CardCleanup.tsx`, `Report.tsx`: the Overview line.
- `src/renderer/src/tools/mac-leftovers/tool.tsx`: the three-way choice.
- `test/card-sweep.test.ts`: tests on temp folders.

## Decisions and why
- Deleted, not set aside. The brief's rule against deleting was overridden for these files only, as the owner asked: they hold nothing a person made.
- Default is "ask". A look never writes. Eject cleans only after "always".
- Identity check: a file swapped between the look and the removal is kept.
- Sample card is never cleaned.
- Windows system folders (`System Volume Information`, `$RECYCLE.BIN`) are now skipped by the finder, so the Mac tool doesn't offer them either.

## Not done or not tested
- The line that appears on a real card's Overview was not screenshotted. The sample card is excluded by design, and the built app's main process failed to load here (see the PR).
- A change stopped partway (the skip) is not tested.
- Real Windows and Linux runs: not done.

## If this breaks, look at
- `src/core/card-sweep.ts` (`removeOne`) for what gets deleted, and `src/core/mac-leftovers.ts` (`judgeFile`, `walk`) for what is found.
- `src/main/index.ts` (`cards:eject`, `clearLeftovers`) for the order and the busy flag.
