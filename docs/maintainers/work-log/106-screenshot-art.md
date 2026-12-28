# 106: Use a screenshot as a game's picture

**What it does.** In the screenshot gallery, open one screenshot and press "Use as this game's picture…". The game
is chosen for you when the screenshot's name matches exactly one game in its console. Otherwise the person picks it.
Search narrows the list. Pick "Whole picture" or "Fill the box (crop to the middle)", then "Show the change" shows the
old and new pictures side by side. "Save change" uses the same change as "Change picture" (#105), so History can undo it.

**Files.**
- `src/core/screenshot-art.ts`: the two modes, the crop and size rules, and the checks on the window's numbers.
- `src/main/tools/screenshots.ts`: `shotForArt`, which turns a screenshot number from the last scan into its card entry.
- `src/main/index.ts`: `art:shot-picture`, which reads the screenshot, checks it, cuts and resizes it, and keeps the PNG
  in the same token store as a picture from the computer. Preview and apply are the existing handlers.
- `src/preload/index.ts`: `shotPicture`.
- `src/renderer/src/tools/screenshots/UseAsPicture.tsx`: the panel. `tool.tsx` shows it under an open screenshot.
- `test/screenshot-art.test.ts`: geometry, input checks, and the change itself with a screenshot as the source.

**Decisions.**
- Only the screenshot is read. The card is never written by the screenshot step. The save is picture-change's one
  writer, so there is still one gamelist editor and one undo.
- "Fill the box" cuts a square from the middle. The box shape is not known here, so the square is a guess. Change
  `artGeometry` if the themes you use want another shape.
- Sizes follow picture-change: the longest side is at most 1024 px, and a file must be a real PNG or JPEG under its limits.
- Match: a game counts only when there is exactly one game in the same console whose file name (without its last
  extension) equals the screenshot's game name. Two matches means no preselection.

**Not done or not tested.**
- Two games partitions: picture-change refuses when the card has more than one, so the save fails there with its
  reason. The screenshot itself can be read from either partition.
- A game with no gamelist.xml entry is refused with picture-change's reason. It does not get a new entry.
- The new picture is not decoded in the tests (they use headers only). The crop and resize run in the app and were
  checked by eye with one preview, not by the test suite.
- Not tested on Windows; no path is built with `join` for a card path in the new code.

**If this breaks, look at.** The "Use as this game's picture…" panel in `UseAsPicture.tsx`; the `art:shot-picture`
handler in `src/main/index.ts` (the sizes and the token); `artGeometry` for the crop; and the change itself in
`src/core/picture-change.ts`, which is unchanged.
