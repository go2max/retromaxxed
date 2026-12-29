# 337: When the app itself crashes

## What it does
When the main process or a window fails, the app writes one small note on this computer: the day, the app version, the system, whether a card change was running, and the cleaned error. The newest 10 are kept. Nothing is sent. The next start shows a calm banner. If a change was running, the banner says whether the card's last change was finished, using the existing change log check (#116). A page that fails shows "Open again" and the rest of the window stays. The help bundle (#77) includes the notes.

## Files
- `src/core/crash-note.ts`: cleaning (paths, file names, known names, then the help bundle's line cleaning), note shape, save/read/prune, banner lines, the change sentence. Never throws.
- `src/main/crash-guard.ts`: uncaught errors and rejections, `render-process-gone`, the window IPC, forced-crash switch.
- `src/main/index.ts`: installs the guard before the app is ready, passes the busy check and the change check.
- `src/main/tools/help-bundle.ts`, `src/core/help-bundle.ts`: crash notes become `app/crash-notes.txt`.
- `src/preload/index.ts`: `studio.crash` (banner, dismiss, forced, report, notice).
- `src/renderer/src/CrashNotes.tsx`: start-up banner, page error boundary, test probe. `App.tsx`, `main.tsx`, `styles.css`: wiring and styles.
- Tests: `test/crash-note.test.ts`, `test/crash-change.test.ts` (real change log, finished and stopped).

## Decisions and why
- Cleaning reuses `cleanLines` from the help bundle, so the same rules apply. Paths are removed first, including ones with spaces, then known names, then game and card file names.
- A job running at a main-process error: note, message box, `app.exit(1)`. Changes write their record before each step, so History can read what was finished.
- No job: the app keeps running and the window is told a note was kept.
- A note that cannot be written (full or read-only disk) is kept in memory for this run and the banner says so.
- Window reports are capped at 20 per run, so a loop in the page can't fill the disk.
- `RK3326_FORCE_CRASH` only works when the app is not packaged. It is used for the real-app checks.

## Not done or not tested
- The window's own message box for a stopped page is a native dialog. It was checked on Linux under xvfb only.
- Cleaning can drop more than needed: a path with no closing mark swallows the rest of the line.
- Renderer and banner checks are screenshots, not unit tests. Screenshots: `work/crash/` in the scratchpad, light 1080 and dark 640.
- Not tested on Windows or macOS.

## If this breaks, look at…
- No banner after a crash: `crash-notes/` in the app data folder, `readNotes` in `src/core/crash-note.ts`, and `crashBanner` in `src/main/crash-guard.ts`.
- Personal text in a note: `cleanCrashText`. Add the case to `test/crash-note.test.ts`.
- A window that stays blank: `PageBoundary` in `src/renderer/src/CrashNotes.tsx`.

## Done when (for the pull request text)
| Done when | Result | Test |
|---|---|---|
| A forced crash in each part leaves a readable note without personal details | met (real app: main, job, window, render, renderer stopped) | `cleaning a crash text`, real app runs |
| A crash during a change leads to the right sentence | met (real change log: finished, not finished; no card: could not be checked) | `crash-change.test.ts` |
| A full or read-only disk doesn't cause a second crash | met (real app with a blocked folder; unit: full disk, read-only location) | `keeping the notes on disk` |
