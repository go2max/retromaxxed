# 23: Download a system image inside the app

## What it does
Looks up a project's newest GitHub release, lists its image files, and downloads the one chosen in the move flow's
"Download it" step (beside "Open the release page"). Partial files resume; the finished archive goes to the existing
unpack-and-check step. Nothing is written to a card here.

## Files
- `src/core/system-download.ts`: download plan, press, resume, redirects, stall = lost, newer-release check.
- `src/core/release-lookup.ts`: releases address, one request to the release API, asset checks, grouping, checksums.
- `src/main/download-ipc.ts`: window calls (ids only), events, state file (last tag, pending item).
- `src/renderer/src/move/DownloadPanel.tsx`: the panel; placed in `StepSystem.tsx` (`StepDownload`).
- `src/main/move.ts`: image record extracted to `recordCheckedImage`, shared by a chosen file and a download.
- `src/preload/index.ts`: `download` API. `src/core/systems.ts`: optional `downloads` (unused by the lookup now).

## Decisions
- Addresses come from the release API, for the repo of the `releases` address only (strict pattern). Assets need the
  exact prefix https://github.com/<owner>/<repo>/releases/download/, a safe name, a whole size. A digest counts only as
  sha256 with 64 hex. A checksum file is read at plan time, only when no digest exists.
- Sleep or silence for 60 s is a lost connection. Pause and stop go to the person's signal only.
- Stop removes the partial files. Pause keeps them. A changed file is removed; the person presses again.
- Test-only: `RK_TEST_DOWNLOAD_BASE` (127.0.0.1 only) is ignored in a packaged app.
- Folder: the app's own folder, shown by name only.

## Not done or not tested
- "Set up my new cards" has no image step: its system card is copied from the old card. Not wired there.
- No suggestion of one file: the data names no file-to-handheld match.
- Real GitHub untested (no internet). Screenshots use a made-up release server.
- The main handlers have no unit tests; the core and lookup have 61 tests.

## If this breaks, look at
- `download-ipc.ts` `download:start` (press check, record, state) and `planView`.
- `release-lookup.ts` `validAssets` (asset checks) and `lookupLatest` (status to reason).
- `DownloadPanel.tsx` state flow (`stopped`, `running`, `plan`).
