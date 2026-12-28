# 104 Screenshot Gallery

## What it does
A tool in the Pictures and sound group. It finds the screenshots the handheld took (RetroArch's default name: game name, then date and time, then .png) and shows them by game, newest first, as a thumbnail grid. You can open one at full size, copy chosen ones to a folder on the computer, or delete chosen ones. Delete first shows the exact files, then moves them to the card's archive so History can undo it.

## Files
- `src/core/screenshots.ts`: finds screenshots and reads one safely. Only reads.
- `src/main/tools/screenshots.ts`: joins the work to the window (scan, full, copy, preview, remove).
- `src/renderer/src/tools/screenshots/tool.tsx` and `tool.css`: the screen.
- `test/screenshots.test.ts`: tests on a made-up card.

## Decisions and why
- Screenshots are looked for in two places only: directly inside a console folder, and in a top-level `_screenshots` folder (RetroArch's shared setting). Media folders (images, videos, covers...) are never read for screenshots.
- A file counts only if its name ends in a date and time and it is a .png. `.p8.png` (PICO-8) is always excluded.
- A screenshot whose game name matches no game in its console is shown under "Unmatched". It is never hidden.
- Shared-folder screenshots are matched to a console only when exactly one console has that game.
- Delete reuses `planFiles` and `applyPlan` in changes.ts, so it moves files to the archive and History can undo it. No new undo code was added.
- Copy writes new files on the computer with the same names (Windows-forbidden characters become "_"). It never overwrites: it adds " (2)". Each copy is checked against the original by SHA-256. The card is only read.
- The window gets only item numbers. Delete previews work on one games partition at a time, so each step maps back to one screenshot.
- Thumbnails are read for the first 120 items only, to keep the reply small. Full size is one image at a time.

## Not done or not tested
- Not tested on a real handheld or a real card. Folder locations for dArkOS and older ArkOS are from the issue, not checked on a device.
- Standalone emulators (for example PPSSPP) are not covered.
- Renaming on export (cleaning names) is not built. Names are kept.
- Screen not looked at in the running app (no display on the build machine). The build passes.
- Using a screenshot as cover art is #106, not here.

## If this breaks, look at
- Nothing found: `SHOT` and `parseShot` in `src/core/screenshots.ts`, and the folder names in `findScreenshots`.
- Wrong game group: the stem matching in `findScreenshots` (`normalise`, `stems`).
- Copy says "could not copy": `readShotBytes` (size and PNG checks) and `writeNew` in `src/main/tools/screenshots.ts`.
- Delete does not show files: `preview` in `src/main/tools/screenshots.ts`.
