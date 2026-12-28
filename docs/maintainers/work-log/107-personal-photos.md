# 107: Personal photo loader

## What it does
Takes the owner's JPG or PNG pictures, turns each upright using its EXIF rotation, fits or fills it to
640 by 480, and writes a fresh JPG to the `photos` folder on the games partition (`rk-photo-001.jpg`, ...).
The originals are only read. It can also list the copies this app made and set chosen ones aside
(moved to the card's holding folder, undoable in History). The page says where the copies are and that
no steps for viewing them are checked yet for the system on the card.

## Files
- `src/core/personal-photos.ts`: header reading, size limits, rotation, placement, the private-data check,
  numbering, read-only listing, and `photoViewingNote` (the viewing text per system family).
- `src/main/tools/personal-photos.ts`: the window's actions. Decodes and encodes with Electron's nativeImage.
  The list action also reads the card's family with `identifySystem`.
- `src/renderer/src/tools/personal-photos/tool.tsx` and `tool.css`: the screen.
- `test/personal-photos.test.ts`: header, rotation, placement, metadata, listing, copy, undo, viewing note.

## Decisions and why
- No new packages. nativeImage re-encodes, so the copy has no EXIF, XMP or GPS.
- Copy names are made by the app; numbers go after the highest copy already there, so nothing is overwritten.
- Viewing steps: none are checked for any system. The repo's docs and data have none; the issue's
  "Good to know" (RetroArch's image viewer) is unverified, so the page only mentions it as a maybe.
  Steps go in `photoViewingNote` only after they were tried on that card.
- The viewing note has its own state in the screen, so it stays after a copy clears the list.

## Checked
- Unit tests: 37 pass (photos and game guide). Breaking the folder separator made 2 tests fail.
- Real app under xvfb, sample card with one photo in the photos folder: the page shows the ArkOS-family
  line and the not-checked line, no errors. Earlier: rotation, GPS removal, damaged file skipped.

## Not done or not tested
- Viewing on a real R36S, per system: not checked. Tracked on #305. The slideshow setting is not changed (#126).
- HEIC is not supported (no decoder added); such files are skipped with a message.

## If this breaks, look at
- Sideways copies: `orientPixels` / `tiffOrientation` in the core file.
- Copies that still hold data: `convertPicture` in the main tool (must always encode a new bitmap).
- The viewing text: `photoViewingNote` in the core file, and `cardFamily` in the main tool.
