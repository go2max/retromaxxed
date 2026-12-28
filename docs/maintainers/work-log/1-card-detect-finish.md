# Issue 1: finish card detection

## What it does
- Lists the handheld cards plugged into the computer, by name and size.
- When two cards show the same name and size, the second gets "(2)".
- Where a card has parts this computer can't open, or shows no parts at all, the app says so plainly and gives one note about the format prompt: choose Cancel or Ignore.
- The note appears on the empty screen (only when a listed card has such a part), in the card's Storage section, and once in the card writing step.

## Files
- `src/renderer/src/card-notes.ts` (new): the note text, `hasUnreadablePart`, `cardLabels`.
- `src/renderer/src/App.tsx`: card list shows size; Welcome shows the note only when needed.
- `src/renderer/src/Report.tsx`: Storage says "can't open any part" for no partitions, and shows the note.
- `src/renderer/src/move/StepWrite.tsx`: three repeated format lines became one note at the bottom.
- `test/card-notes.test.ts` (new).
- Detection in `src/core/drives.ts`, `src/core/safety.ts` and `src/core/scan.ts` was not changed.

## Decisions
- A card with no partitions counts as "can't open", not "empty". Windows can hide partitions when its partition query fails, so "empty" would be wrong.
- Name and size tell cards apart, not drive ids or reader names.
- The note is one sentence, shown once per screen.

## Not done or not tested
- Not run on a real card, Windows or Mac. Insert and removal rely on the existing 4-second poll, which was not changed.
- A USB stick is still listed as a card (the computer reports it the same way). It shows "Not recognised".
- Screenshots in the real app were not taken.

## If this breaks, look at
- `hasUnreadablePart` in `src/renderer/src/card-notes.ts`: the warning and "can't open" wording depend on it.
- `cardLabels`: check the card list in App.tsx when two cards are plugged in.
- The poll in App.tsx, if a card does not appear after insert.
