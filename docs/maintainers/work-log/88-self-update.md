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

## Mac copy updates itself (added with the coordinator's notes)

### What it does
- Mac copy in an Applications folder that can be written: the same flow as installed Windows. Download only after the press, SHA-512 and size from latest-mac.yml, unpack with ditto, check one .app (bundle id, version, no links out, codesign --verify --deep --strict), install on Restart now or on close while free.
- Swap: the running .app moves to `.RetroMaxxed.app.previous` (hidden, same folder), the new one takes its place; any error moves the old one back. The hidden copy is removed at the next start of the new version (`macStartup`).
- Not in Applications (Downloads, disk image, /AppTranslocation/): a line with **Move to Applications** (after a press; `app.moveToApplicationsFolder`, conflict handler asks before replacing) and **Not now** (saved in `mac-update.json`; Settings keeps the line).
- Intel copy on an Apple chip (`app.runningUnderARM64Translation`): the same-version Apple chip zip, one press, then Restart now. Never the other way.

### Files
- `src/core/mac-update.ts`: rules, manifest, zip pick, bundle check, swap, the download-and-check pipeline (tools and transport injected).
- `src/main/mac-update.ts`: Electron wiring, the `Updater` for the Mac copy, the chip, Move to Applications, the relaunch helper.
- `src/main/app-update.ts`: the hooks only (darwin in startUpdateChecks, `mac` in the view, handler registration).
- `src/renderer/src/AppUpdateLine.tsx`, `src/preload/index.ts`: the two lines and the four calls.
- `scripts/check-mac-update.mjs`: the real Mac run (two signed bundles, a local source, steps a to e). Step in `.github/workflows/mac-disk.yml`.
- `test/mac-update.test.ts`: rules, the bundle check, the swap with interruptions, the download with a fake source.

### Decisions and why
- Equal version is allowed only for Intel-on-Apple-chip to the Apple chip copy; the window's own update rule (newer only) is unchanged.
- The relaunch after Restart now is a small `sh` helper that waits for this process id, then runs `open` on the same path. No name matching.
- latest-mac.yml comes from `releases/latest/download/`, read with the project's https transport (redirects followed only to GitHub's file hosts).
- The Mac copy's downloads use `stageUpdateZip` in core, not `runDownload` (that one is for system images).

### Not done or not tested
- Not run on a real Mac here (this is a Linux container). scripts/check-mac-update.mjs has not run anywhere yet.
- Electron's `moveToApplicationsFolder` from a translocated path: not verified. Electron's docs do not say. If it does not move the copy, the line says to drag it by hand. Check on a Mac.
- Whether macOS refuses the swap under App Management: not seen. The message names the setting; it is not tested.
- The start page: the lines are in the Settings update block only (AppUpdateLine). A separate start-page line was not built.
- The reason for a failed install is kept in memory and shown only where the window reads `mac.problem`.
- Quarantine: nothing is removed or changed. Whether the downloaded zip carries a quarantine mark is not checked here; the Mac run has not run yet.

### If this breaks, look at
- The swap and its rollback: `swapBundles` in `src/core/mac-update.ts`; the start cleanup: `macStartup` in `src/main/mac-update.ts`.
- Nothing downloads: `fetchManifestFrom` and `stageUpdateZip`; the manifest URL is `MANIFEST_URL` in `src/main/mac-update.ts`.
- The line does not show: `macView()` and `placeProblem` in `src/core/mac-update.ts`.

## Second pass: what the line says (update-check)
- After each check by hand the line names the running version and says "You have the newest version, X. Checked just now." (or "Checked 5 minutes ago"). "Checking…" disables the button. The result is focused and announced.
- A failed check says why, in plain words, with "Try again" and "Open on GitHub": offline, limited (with the reset time from GitHub), GitHub problem (5xx), too slow, page moved, unreadable. The main process writes the reason to the console. Automatic checks stay quiet; Settings shows the last failure.
- A refused redirect or a 404 on the name asks the fixed repository number once more (`REPO_ID_API`). Nothing else is tried.
- The window gets each change as an event (`update:changed`); one listener per window (`src/renderer/src/update-store.ts`). No 15 second poll for the update line.
- A check runs again every 24 hours while the app is open, only with the switch on and the app free.
- Files: `src/core/app-update.ts` (rules and words), `src/main/app-update.ts` (checks, broadcast), `src/renderer/src/AppUpdateLine.tsx`, `src/renderer/src/update-store.ts`, `Settings.tsx`, `src/preload/index.ts`, `.github/workflows/mac-disk.yml` (by-hand measurement of the three addresses).
- Tested: test/app-update.test.ts and test/app-update-words.test.ts against the fake GitHub. One break (fallback off) made 3 tests fail. House tests, tsc and build pass.
- Not done: the running-app walk and the 1080 px pictures for each state. No fake answer can reach the packaged app yet. The 0.1.0 redirect case is shown by the fake only, not on a real Mac.
- If this breaks, look at: `doCheck` and `fetchRelease` in `src/main/app-update.ts`; `readChecked` in `src/core/app-update.ts` for the problem names; `wordsFor` in `AppUpdateLine.tsx`.
