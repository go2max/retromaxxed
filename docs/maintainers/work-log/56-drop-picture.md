# 56 · Drop a picture onto a game

## What it does
Drop one PNG or JPG on a game row in the Games list. The existing "Change picture" preview opens under that row, with
the game and file chosen. Nothing is written until "Save change". Undo is the existing History step. Any other drop
(several files, a folder, a link, a text file named .png, a damaged picture) shows one sentence and changes nothing.
Drops outside a game row do nothing.

## Files
- `src/core/picture-drop.ts`: checks the hand-over (one path) and the file kind from lstat.
- `src/main/index.ts`: `art:drop-picture`. `preparePicture` now uses lstat, so links are refused there too.
- `src/preload/index.ts`: a capture `drop` listener reads the path with `webUtils`, stops the default, and
  `dropArtPicture(id, gameId)` sends the path with the two ids in one call.
- `src/renderer/src/Games.tsx`: `GameRow` is the drop target (hairline frame, one sentence).
- `src/renderer/src/ArtPictureChange.tsx`: takes a `dropped` picture and `onClose`.
- `src/renderer/src/styles.css`, `test/picture-drop.test.ts` (15 tests).

## Decisions
- The window sends only card and game ids. The path exists only in the preload, for one drop.
- Preview, save and Undo are the existing code.
- `stat` became `lstat` in `preparePicture`: this tightens "Choose a picture" too.
- No Crop in the drop panel; the row can't tell if the card's picture is readable.

## Not done or not tested
- Only the Games list is a drop target, not the Artwork tab.
- Windows not run. Real damaged PNG tested as a unit test only.
- "Choose a picture" by keyboard not re-run in the app this time.

## PR text (not opened; branch pushed for review)
Table: Done-when lines and tests are in the final report. Tested: `test/picture-drop.test.ts` and 7 picture/art
suites (155 tests), `tsc`, `npm run build`, and a real-app drag (Electron under xvfb, sample card, 1080 light, 640 dark).

## If this breaks, look at
- Drop does nothing: the `drop` listener in `src/preload/index.ts`, `carriesFiles` in `Games.tsx`.
- "couldn't be opened" for a good file: `preparePicture` and `pictureFileProblem`.
