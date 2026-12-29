# 106 Screenshot to box art (finish)

## What it does
Makes a screenshot the picture of a game in its console's gamelist.xml. This note covers the last gaps:
- A game with no entry in the list now gets a minimal one (path, name, picture). It used to be refused.
- A console with no gamelist.xml yet gets a new, valid list with that one entry.
- Names with `&` or `<` are written escaped and read back as the same name.
- A damaged list is still refused and left exactly as it was.
- A write that fails part way puts the picture back and leaves the old artwork in place.

## Files
- `src/core/picture-change.ts`: planning now handles "no entry" and "no list". New `addEntry`, `NO_LIST_VERSION`.
  A game with no entry must be a real file on the card; existing entries are not checked this way.
- `src/core/edit-details.ts`: new `locateConsoleFolder`, which finds the console folder even with no list.
- `src/core/changes.ts`: new `applyPictureNewList`. Same as `applyPictureEdits`, but the list must not exist yet.
  Undo removes the new list and picture only while they still match what was written.
- `test/screenshot-art.test.ts`: new cases for each point above. The write-failure test mocks `rename` for gamelist.xml.

## Decisions
- A new list file is a separate function, so `applyPictureEdits` keeps its check that the list already exists.
- A list that appears between preview and apply is refused as "changed", using a fixed version for "no list".
- The new entry's title is the file name without its extension.

## Not done or not tested
- No screen change, so no screenshot was taken.
- Not tested on Windows or macOS in this run. The write-failure test simulates a full card; a real full card was not tried.
- Not checked on a handheld: the menu showing the new picture after a restart is on the device checklist (#305).

## If this breaks, look at
`plan` in `src/core/picture-change.ts` (the "no entry" and "no list" branches), then `applyPictureNewList`
in `src/core/changes.ts`. The undo for a created file is in `undoEdit` in the same file.
