# 23: Download a system image inside the app (core part)

## What it does
Downloads a system's image files, keeps partial files, resumes them, checks room, and hands the archive to the existing
unpack-and-check step. The core is built and tested; buttons and screens are not wired yet.

## Files
- `src/core/system-download.ts`: the downloader (plan, press, resume, redirects, newer-release check).
- `src/core/systems.ts`: optional `downloads` list per system, read with checks.
- `test/system-download.test.ts`: 24 tests on a small local server.

## Decisions and why
- `data/systems.json` has only release-page and guide addresses, no file addresses. I did not invent any. `downloads` is
  empty for all four systems, so nothing is downloadable until a maintainer lists the real file addresses.
- Redirects are followed by hand. A target must be https, and on GitHub's two file hosts or the listed host.
- A plan (size, folder, room) comes first. Running it needs a press with the same folder and total size.
- Partial files: `<name>.part` plus `<name>.state.json` (address, size, ETag or Last-Modified, bytes). Resume sends
  Range with If-Range. A 200, a 416, or a changed size or mark removes the partial; the person presses again.
- Room = bytes still to come + smallest card the system needs (stands for unpacked size) + margin.
- A typed hash goes through the existing `compareTyped`. The data holds the hash kind only, so nothing is compared alone.
- Paths use "/" concatenation, never `path.join`. Disk-full is simulated.

## Not done or not tested
- No window: no buttons, progress bar, pause button, restart offer, or "newer version" line in the move or new-card flows.
- Not run in Electron. Real GitHub untested (no internet in tests).
- No system has a direct file address yet: nothing can be downloaded in the app today.
- The newer-version check needs the caller to pass the tag of the last download; nothing stores it yet.

## Done-when lines
- Listed https only, after a press showing size and folder: core met (`press-mismatch`, `not-listed`, `http refused`).
  Not met in the app: no window, no addresses listed.
- Pause, resume, lost connection, restart; changed file starts again and says so: core met (pause, lost, restart,
  changed, Range-ignored tests). Changed file is removed; the person presses again.
- Room checked first: met (`shows size, folder and room`, `refuses ... room`).
- Parts joined; missing or wrong part, wrong hash: met (two-part unpack, `missing part`, `wrong typed hash`).
- "Newer version" on this page only, nothing installed: core met (`newer-version note`). Not wired.
- Small server only, never the internet: met.

## If this breaks, look at
- `downloadOne` (resume checks), `openFollowing` (redirect hosts), `runDownload` (room, parts, hash, unpack order).
