# 107: Personal photo loader

## What it does
Takes the owner's JPG or PNG pictures, turns each upright using its EXIF rotation, fits or fills it to
640 by 480, and writes a fresh JPG to the `photos` folder on the games partition (`rk-photo-001.jpg`, ...).
The originals are only read. It can also list the copies this app made and set chosen ones aside
(moved to the card's holding folder, undoable in History).

## Files
- `src/core/personal-photos.ts`: header reading (size and orientation, no decode), size limits, rotation,
  screen placement, the "still has camera or location data" check, numbering, read-only listing.
- `src/main/tools/personal-photos.ts`: the window's actions. Decodes and encodes with Electron's nativeImage.
  Copies go through `applyStreamedFiles`; removal through `planFiles` and `applyPlan`.
- `src/renderer/src/tools/personal-photos/tool.tsx` and `tool.css`: the screen.
- `test/personal-photos.test.ts`: header, rotation, placement, metadata, listing, copy and undo tests, and the viewing note per family.

## Seeing them on the handheld (added)
- The photos page now says where the copies are and which system the card holds (`photoViewingNote` in the core file,
  family from `identifySystem`, read in the list action). For ArkOS-family, EmuELEC-type and unknown cards it says there
  are no checked steps yet. Steps are an empty list; none is guessed.
- Source checked: the repo's docs and data had no steps for viewing photos. The only hint is the issue's "Good to know"
  (RetroArch's image viewer, to verify on a real card). The page says it is not checked.
- The note is kept in its own state, so it stays on the page after a copy clears the list.

## Decisions and why
- No new packages. nativeImage re-encodes, so the copy has no EXIF, XMP or GPS. Rotation is done on pixels
  before resizing, in plain code that tests can check without Electron.
- Size is read from the header and refused before decoding if over 30 million pixels or 20,000 a side.
- Copy names are made by the app. Names from the computer never reach the card. Numbers go after the
  highest copy already there, so nothing is overwritten.
- JPG at 85% quality; transparent pixels turn black. Copies plus 16 MB must fit free space, or nothing is copied.

## Checked
- Unit tests: 31 pass. Breaking one rotation case made a test fail.
- Real app under xvfb, pictures chosen through a stubbed dialog: a phone photo tagged rotation 6 came out
  upright; a PNG tagged rotation 3 came out turned. Originals had GPS and camera data, copies had none.
  A damaged file and a file claiming 20,000 by 20,000 were skipped with a message; the rest were copied.

## Not done or not tested
- Viewing on a real R36S: not checked. The slideshow setting is not changed (that is #126). Real steps per system go on #305.
- HEIC is not supported (no decoder added); such files are skipped with a message.
- Removing copies was not run in the app. The preview shows names and sizes, not the picture.

## If this breaks, look at
- Sideways copies: `orientPixels` / `tiffOrientation` in the core file.
- Copies that still hold data: `convertPicture` in the main tool (must always encode a new bitmap), and `carriesPrivateData`.
- "Couldn't tell how much space the card has": `freeOnGames`, which reads statfs on the games folder.
