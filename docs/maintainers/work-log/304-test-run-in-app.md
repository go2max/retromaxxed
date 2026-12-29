# 304: Game test run in the app (work log)

**What it does.** Brings the Game Test Run harness (mGBA, tools/test-run-harness/) into the app: builds it on four
platforms in GitHub Actions, puts the matching one in the downloads with its checksum and licence text, and checks
the checksum before the app would run it. The Tools tab shows whether test runs are available in this build.

**Files.**
- `tools/test-run-harness/harness.c`: Windows and macOS changes (see the commits).
- `tools/test-run-harness/build.sh`, `ci-windows.sh`, `stage.mjs`: build, MinGW on Windows, staging with checksum (`--check` too).
- `.github/workflows/test-run-harness.yml`: the reusable job (workflow_call, plus workflow_dispatch and a branch push
  trigger for testing, see below).
- `.github/workflows/package.yml`: waits for the four harnesses, checks each one, packs the matching one.
- `electron-builder.yml`: `extraResources` from `build/test-run/${os}-${arch}` to `resources/test-run`.
- `src/core/test-run/locate.ts`: finds the program and checks it; `src/core/test-run/quick.ts`: 60-second probe run and the plain words.
- `src/main/tools/game-test-run.ts` and `src/renderer/src/tools/game-test-run/tool.tsx`: the status screen.
- Tests: `test/test-run-locate.test.ts`, `test/test-run-quick.test.ts` (real harness when `RK_TEST_RUN_HARNESS` is set).

**Decisions.**
- Windows MinGW tools come from pacman on the runner image, not a third-party action: the action's commit could not be
  looked up from this session.
- Reusable job, no new events: `workflow_call` from packaging, `workflow_dispatch`. A `push` trigger for this branch is
  temporary, because dispatch only sees the default branch.
- Checksum format is `sha256sum`'s, so it can be checked by hand.
- A missing or changed harness is "Test runs aren't available in this build". The app does not stop.
- The mac link fix is a stub for the portable.ini lookup (the harness never reads one). Cause not confirmed on macOS.

**Not done.** "Test this game" on card games, the background run while copying, the help-level options (#348), the
screen pictures at 1080 light and 640 dark, the real-app run under xvfb. No pull request was opened (brief).

**Not tested here.** Windows and macOS builds: only in the GitHub run (links in the report). Packaged app with the
harness inside: the Package workflow checks for `resources/test-run/harness.sha256`, not the app's own check.

**If this breaks, look at.** `harness.c` (`#ifdef _WIN32`, `__APPLE__` stub); `stage.mjs --check` (checksum format);
`src/core/test-run/locate.ts` (paths: packaged `resources/test-run`, developer `build/test-run/<os>-<arch>`);
the `extraResources` line in `electron-builder.yml`; the mGBA logs artifact of a failed harness job.
