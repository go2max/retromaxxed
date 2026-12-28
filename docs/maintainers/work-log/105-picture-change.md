# Change a game's picture (#105)

## What it does
In the Games tab's Artwork view, each game row has "Change picture…". The person picks a PNG or JPEG
from their computer, sees the old and new pictures side by side, then saves or cancels. Saving writes a
new PNG beside the old one and points the console's gamelist.xml at it. One Undo in History reverses both.

## Files
- `src/core/picture-change.ts`: header-only size checks, planning (reads only), apply.
- `src/core/changes.ts`: `applyPictureEdits` (narrow). Lets a change hold one edited list and one new `.png`.
  `runEdits` and the stored-record check accept `.png` only as a file the change created.
- `src/core/edit-details.ts`: some list helpers are now exported (`locate`, `readListBytes`, `strictText`, `normalisePath`,
  `escapeValue`). Each entry also records where its `</game>` starts. No logic changed.
- `src/main/index.ts`: `art:pick-picture`, `art:picture-preview`, `art:picture-apply`. The dialog and resize live here.
- `src/preload/index.ts`: `pickArtPicture`, `artPicturePreview`, `artPictureApply`.
- `src/renderer/src/ArtPictureChange.tsx`: the row's button, the side-by-side preview, save and cancel.
- `src/renderer/src/Artwork.tsx`, `useArtwork.ts`, `styles.css`: wiring, the in-place refresh and a notice above the list.
- `test/picture-change.test.ts`: headers, refusals, a full apply and undo, shared pictures, a missing picture,
  a stale list, invalid XML, path tricks, and a 10,000-game list.

## Decisions
- The old picture is never overwritten or deleted. It stays where it is, and the list stops pointing at it.
  The new file gets a new name (`<game>-new-<6 hex>.png`) in the same folder, or in `images/`.
- Games in the same list that use the old picture keep it. Only the list of the chosen console is checked for this.
- The file is chosen in the main process. The window gets a token and sizes, never a path.
- Pictures are checked from their header first: size in bytes (30 MB) and pixels (40 million) before any decoding.
  Resizing (nativeImage) scales the longest side to 1024 px and always writes a PNG.
- Cropping is not built. It needs a choice of crop box per screen size, which is more than a simple fixed choice.
- Undo is in History, the existing screen.

## Not done or not tested
- Not seen on a handheld: a replaced picture showing after the menu restarts is unverified.
- Not checked: the other consoles' lists for shared pictures; cropping; gameplay pictures; the Windows file dialog.
- Missing and unreadable pictures are still flagged by the existing check (`checkArtwork`), unchanged.

## If this breaks, look at
- A "changed" result on save: `plan()` in `picture-change.ts` compares the list's hash with the preview's.
- A picture that won't write or undo: `runEdits` and `runUndoEdits` in `changes.ts`, and `validateEdits` (the stored record check).
- A list that comes back wrong: `pointAt()` in `picture-change.ts` (only the picture tag's bytes should move).
- Nothing happens on "Change picture…": `art:pick-picture` in `src/main/index.ts` (the dialog) and `preparePicture`.
