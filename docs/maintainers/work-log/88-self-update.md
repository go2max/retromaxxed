# 88: The app checks for a newer version itself

## What it does
- When the app starts, a little after the window opens (20 seconds), it asks GitHub for the newest published release.
- A newer release, for this system, is downloaded and checked: its size and SHA-256 must match the release's `SHA256SUMS.txt`. Then it is saved in the Downloads folder under its own name. It never over-writes a file; a second copy becomes `name (2).ext`.
- Mac, Windows (portable, zip and installer) and Linux (AppImage) all use this same path. Nothing is run, nothing is replaced and the Mac quarantine mark is not touched.
- The side panel has one quiet block: a line of text, "Check now", "Skip this version" (after a version is found), "Show in Finder" or "Show in folder" (after a save), and a switch for the checks. The switch is on by default.

## Files
- `src/core/app-update.ts`: the rules, with no Electron. Versions, release JSON, file names, checksum list, https and GitHub-host check, download with redirects by hand, size and stall limits, hash check.
- `src/main/app-update.ts`: settings file, start timer, busy check, saving to Downloads, IPC.
- `src/preload/index.ts`, `src/main/index.ts`: bridge and start-up call (after the self-check exit, so the self-check never contacts GitHub).
- `src/renderer/src/AppUpdateLine.tsx`, `src/renderer/src/App.tsx`, `src/renderer/src/styles.css`: the line.
- `test/app-update.test.ts`: 37 tests against a fake GitHub (newer, same, older, draft, pre-release, broken JSON, wrong hash, half download, redirect to another host, offline, slow, too large, switched off, busy, skipped version, no file for this system).
- `.github/workflows/release.yml` (new), `package.yml` (adds `workflow_call`, smoke test ignores the Setup program), `release-notes.yml` (now started by hand only), `electron-builder.yml` (NSIS per-user installer).

## Decisions and why
- No electron-updater. The brief says no new packages. The download and check are our own small code, so the same rules cover all three systems.
- Installed Windows and AppImage: the file is saved and checked, but NOT installed in place. Installing in place needs electron-updater or its own replacement code. Not built here.
- Busy or a change plan open: no download, no save, no notice. The check waits 10 minutes and tries again. A manual check shows "The app is busy".
- Drafts and pre-releases are never offered. Only `releases/latest` is read, and the JSON is checked again.
- Release text (the notes) is never shown in the app. Only the version and file name are.
- The release workflow makes ONE draft: it is started by the tag, calls the Package workflow, and does the notes itself. The tag trigger was removed from release-notes.yml, so two workflows cannot race to make the draft.
- New action pins use full commit SHAs (checkout, setup-node, download-artifact at v4). package.yml still uses tags, as before.

## Not done or not tested
- A real update on Windows, Mac and Linux. There is no published release to test against. Tested only with the fake GitHub.
- "After an update, show what changed": needs the in-place install first.
- Windows SmartScreen and Mac Gatekeeper behaviour on the downloaded files: not tried.
- The release workflow has not been run. It is only checked for valid YAML.
- Screenshots: idle state only. Other states are covered by tests, not pictures.

## If this breaks, look at
- The check is `doCheck` in `src/main/app-update.ts`. The rules it uses are in `src/core/app-update.ts`.
- Nothing shows up: `startUpdateChecks` in `src/main/index.ts` (it runs only after the window opens) and the settings file `app-update.json` in the app data folder.
- A file is refused: `checkDownload` and `downloadBytes` in `src/core/app-update.ts`. The message is in `refusalText`.
- The release has two drafts or no files: `.github/workflows/release.yml`, the "Gather the release files" step.
