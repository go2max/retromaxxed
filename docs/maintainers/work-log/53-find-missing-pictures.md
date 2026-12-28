# 53 Find Missing Pictures

## What it does
A tool in the Pictures and sound group. For games with no picture on the card, it looks for box art, a title screen or an in-game shot in Libretro's public thumbnail collection (`https://thumbnails.libretro.com`). It shows what it found, with thumbnails and ticks. Only ticked pictures are written, through one change, so one Undo takes back that run. Nothing runs until the button is pressed.

## Files
- `src/core/box-art-finder.ts`: console names, addresses, listing parser, name cache, matching, scan, prepare.
- `src/main/tools/find-missing-pictures.ts`: joins the work to the window (scan, thumb, apply). Converts pictures with nativeImage.
- `src/renderer/src/tools/find-missing-pictures/tool.tsx` and `tool.css`: the screen.
- `src/core/changes.ts`: new `applyPictureBatch`, one change for many new PNGs and lists. Same checks as `applyPictureEdits`.
- `src/core/picture-change.ts`: `pointAt` is now exported and reused.
- `test/find-missing-pictures.test.ts`: fake server (replaced fetch), temp cards.

## Decisions and why
- Reused: `libretroName` and `indexList`/`describeName` (art-index, duplicates), `checkArtworkWith` (status "missing" = no picture listed), `readList`/`pointAt`, `pictureSize`, `checkDrive`, `gamesPartitions`, the ledger.
- Console names come from `data/art/index.json` (the repos' names). All 44 mapped names return 200 on thumbnails.libretro.com (checked with HEAD).
- Sources opened: https://docs.libretro.com/guides/roms-playlists-thumbnails/ (folders `Named_Boxarts`, `Named_Titles`, `Named_Snaps`; replaced characters), https://thumbnails.libretro.com/ (folder pages are plain HTML listings). The GitHub repositories were not opened (no access from this session), so the names are from data/art.
- Only "missing" games are looked at. A listed picture that is missing from the card is left alone.
- Exact file name is ticked by default. The same title in another region or version is offered, not ticked. Two equal matches give nothing.
- Any redirect is refused. 429 stops every later request in the run. Two requests at a time, 250 ms pause.
- Limits: lists 16 MB, pictures 8 MB, 20-30 s timeouts. Lists cached in the app's data folder for 7 days.
- One apply writes at most 200 pictures, as one change.
- Cancel keeps the games already downloaded and lists the rest as cancelled.

## Not done or not tested
- Not tested on a real handheld: "shows on the handheld" is checked only by the picture being in the list and on the card.
- The screenshots used a copy of the built app with the tool's calls answered by drawn pictures. The one run on the sample card did reach the real server.
- Libretro's own docs list the same replaced characters, without the double quote; the code follows the issue and the existing rule.

## If this breaks, look at
- `scanMissingPictures` (status filter) and `prepareMissingPictures` (edits, list version check).
- `getBytes` for limits and redirects; `parseListing` if the server's page layout changes.
