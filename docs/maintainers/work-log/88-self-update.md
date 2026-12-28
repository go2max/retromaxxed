# 88: The app checks for a newer version itself

## What it does
- On start (20 s after the window opens) it asks GitHub for the newest published release. Off means no request by itself.
- **Installed Windows and a writable AppImage** install in place with electron-updater 6.8.11 (exact pin; MIT licence; it pairs with electron-builder 26.18.0). It downloads only after our own rules say yes, checks SHA-512 from latest.yml, and installs when you press **Restart now** or close the app, but only while the app is free.
- **Mac, Windows portable and zip, unwritable AppImage**: nothing is downloaded. The line says "Version X is out" with **Open on GitHub** (fixed releases page).
- **Check for updates** always works, even with the switch off.

## Files
- `src/core/app-update.ts`: rules, no Electron. Versions, release JSON, https and GitHub-host check, reading with a size limit and a stall limit.
- `src/main/app-update.ts`: check, mode choice, electron-updater events, busy checks, install on quit, Restart now.
- `src/main/index.ts`: `updateIsFree()` (covers every job, see below); handlers registered before the window.
- `scripts/check-update-files.mjs`: release check. Every latest*.yml, app-update.yml, SHA-512 and size, blockmaps.
- `.github/workflows/release.yml`, `package.yml`: uploads and gathers the update files, runs the check, one draft.
- `electron-builder.yml`: `publish: github` names the source (nothing is uploaded from here; `--publish never` stays). AppImage named `linux-x64`.

## Decisions and why
- electron-updater's own quit listener would start a pending install on any quit, busy or not (`BaseUpdater.addQuitHandler`, node_modules/electron-updater/out/BaseUpdater.js). So `autoInstallOnAppQuit` is off, and our quit hook calls `install` only when `isFree()` and exit code 0.
- `quitAndInstall` closes windows before its quit (its docs, AppUpdater.d.ts). It is only called from Restart now, and only when free.
- Installed Windows is found by the uninstaller the NSIS installer writes beside the app (`Uninstall RK3326 Studio.exe`, electron-builder templates/nsis/common.nsh). Not by a folder name. The portable launcher sets PORTABLE_EXECUTABLE_FILE, which is checked first.
- Electron's `net.fetch` rejects `redirect: 'manual'` ("Redirect was cancelled"). Proved in the real Electron 45 here with a local 302. `'error'` refuses the redirect, and `'follow'` resolves. So our reads use `'error'`, as the app's other calls do.
- Each start is a fresh check. Nothing is saved and nothing is over-written.
- `isFree()` covers: busy flag, change plan, card check, compare, art check, tool runs, handheld check, move steps and hashing, flash. Open previews in tool maps are not counted: an apply takes the busy flag, so a preview alone cannot write.

## Not done or not tested
- A real update on Windows, Mac and Linux (no published release to install from here). Electron's in-place install was not run.
- electron-builder NSIS and the Mac/Windows builds were not run here. Only the Linux AppImage build was run. Its latest-linux.yml and embedded block map were checked; a separate blockmap file for the NSIS installer is assumed, not seen.
- app-update.yml is written into each app folder (`*-unpacked/resources`), not as a standalone download. Release carries a copy from the Windows unpacked folder.
- "Show what changed after an update": not built.

## If this breaks, look at
- The check: `doCheck` in `src/main/app-update.ts`. The rules: `src/core/app-update.ts`.
- Nothing installs: `onAppQuit` and `restartNow` (busy?), and `updateIsFree()` in `src/main/index.ts`.
- Release: `scripts/check-update-files.mjs` and the "Gather the release files" step.
