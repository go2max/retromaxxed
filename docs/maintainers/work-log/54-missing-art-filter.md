# 54: Missing art filter

## What it does

On the Games tab, in the Artwork view, the "Show" list has a **No picture** choice (it was "Missing"). Each console's count follows the chosen filter. A new **Couldn't check** choice lists games whose picture could not be read. Reading only: nothing on the card changes.

- A game with no picture file it can use, or whose listed file is gone, empty, too big or not a plain file, is **No picture** (or **Picture file is missing**).
- A game whose game list or picture file can't be checked (for example, the game list is a folder, or the file can't be opened for a reason other than "not there") is **unchecked**. It is never counted as missing. A line above the list says how many.
- A picture that the game list does not name with an image tag, but which is on the card (`images/<name>-image.png` or `.jpg`, or the thumbnail tag), is shown and labelled "Not linked in gamelist.xml".
- A console with no `gamelist.xml` gives no error: its games are judged by their picture files alone.

## Files

- `src/core/artwork.ts`: the picture check. Adds the `unchecked` status and separates "not there" (`ENOENT`, `ENOTDIR`) from any other failure.
- `src/core/types.ts`: `ArtStatus` gains `unchecked`; `ArtEntry` gains `notLinked`.
- `src/renderer/src/Artwork.tsx`, `src/renderer/src/useArtwork.ts`: the filter choices, the notes and the "couldn't check" line.
- `test/artwork.test.ts`: updated expectations and a new "No picture filter" block.

## Decisions

- The check already existed (#105 and earlier). This change only fixes what counted as "missing" when it could not be read, and adds the labels.
- Not-linked pictures are **not** counted as "No picture". The issue text says "no image entry means missing". The handheld's menu, as the existing code reads it, still shows a picture found by the `-image` file name, so counting it as missing would say a game has no picture when it does. Change `resolvePicture` in `src/core/artwork.ts` if the firmware checks would show otherwise.
- The thumbnail search for many games (#52, #53) is not built: those issues are not in this branch.

## Not done or not tested

- Not tested: a picture file that exists but can't be opened for permission reasons. Root can read everything on Linux, and `chmod` does nothing on Windows. The code path is there; no test proves it.
- Not verified on a real handheld or with real firmware tags.
- Screenshots were taken on the sample card only, which has no unchecked games and no not-linked notes.

## If this breaks, look at

- `resolvePicture` and `fromProbe` in `src/core/artwork.ts`: the order of checks decides missing versus unchecked.
- `isGone` in `src/core/artwork.ts`: a new "not there" error code would be called "couldn't check".
- `matches` and `resultLine` in `src/renderer/src/Artwork.tsx`: what each filter counts.
