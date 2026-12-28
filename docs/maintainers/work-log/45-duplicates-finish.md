# 45: Duplicate and region cleaner, finishing it

## What it does
The Games tab's Duplicates view already grouped copies by name, picked a copy to keep, showed saves,
and set extra copies aside with undo. This change adds the two parts that were missing:

- **Compare contents byte for byte.** A button on the Duplicates view reads copies and says which are
  the same file. Only files of equal size are read, and only groups already shown are checked.
  It shows progress and has a Stop button. Matching copies are labelled "Same file as …". Nothing is ticked.
- **Hacks are never grouped.** A game inside a `hacks` folder is left out of the name matching.

## Files
- `src/core/duplicate-content.ts` (new): the size-then-SHA-256 matcher, and the card-side reader that finds
  each game's single file. Read only.
- `src/renderer/src/SameContent.tsx` (new): the button, progress line, Stop and summary.
- `src/renderer/src/Games.tsx`: small wiring only. Passes `driveId` to the listing, holds the result,
  and adds "Same file as" to the copy details.
- `src/main/index.ts`: `duplicates:compare` and `duplicates:stop`. Own run flag, not the shared `busy` flag.
- `src/preload/index.ts`: `compareCopies`, `stopCompare`, `onCompareProgress`.
- `src/core/changes.ts`: `ownerOf` is now exported. Nothing else changed.
- `src/core/duplicates.ts`: skips games with a `hacks` folder in their id.
- Tests: `test/duplicate-content.test.ts` (new), `test/duplicates.test.ts` (hacks case).

## Decisions and why
- Results are kept in the window only, and cleared when the groups change.
- A game with more than one file is "couldn't tell", not "different". Comparing several files needs a rule we don't have.
- Read errors and a missing file go in `unreadable`. They are never counted as same or different.
- Links and folders are refused by `lstat`. The compare has its own run flag, not the shared busy flag.

## Checked against the issue's "Done when"
- USA, Europe, Japan form one group, USA first: already true (existing tests).
- `(Disc 1)` and `(Disc 2)` never grouped: already true (existing test).
- Archive can be restored in one action: existing undo in `changes.ts`. Not re-tested here.
- Game with a save is flagged before it is moved: already true ("Has a save").
- Arcade folders skipped, unclear matches unticked: already true.

## Not done or not tested
- No test on a real card through `compareCopiesOnCard`. Only the matcher and real files are tested.
- No handheld side (#167). No test with 10,000 games for the compare.
- Multi-file games are not compared at all.

## If this breaks, look at
- "Same file" labels missing or wrong: `findSameContent` in `src/core/duplicate-content.ts`, then `idsOf` and `sameAs` in `SameContent.tsx`.
- Compare button does nothing: `duplicates:compare` in `src/main/index.ts` (null when a run is going or the card is gone).
- Hacks grouped again: the `hacks` check in `findDuplicates` in `src/core/duplicates.ts`.
