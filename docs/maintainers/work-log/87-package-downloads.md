# Issue 87: Package the app as downloads (part 1)

- PR: #200 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `docs/run-the-app.md`, `scripts/after-pack.cjs`, `scripts/check-self-report.cjs`, `src/core/os-image.ts`, `src/main/index.ts`, `src/main/self-check.ts`

## What it does
Packages RK3326 Studio as downloads that run without installing: Windows portable `.exe` and `.zip`, macOS `.zip` (Apple silicon and Intel), Linux AppImage. A **Package** workflow builds all three on GitHub, starts each packaged app with a self-check, and keeps the downloads 14 days. Unsigned-app warnings are explained in `docs/run-the-app.md`.
Nothing is signed, notarized, published or auto-updating.

## Decisions and why
- Per-user normal locations for settings and history. The portable settings folder is **not** done, so this is "Refs", not "Closes".

## Not done or not tested
- Not included: portable settings folder (rest of #87), update notices (#88), release attachment (#93).
- Windows and macOS were not run here; results are in the GitHub workflow run.
- The app does not call `startFlash()` yet on this branch. The self-check starts the helper directly and it exits 2 without touching anything.

## If this breaks, look at…
- Build steps: `scripts/after-pack.cjs` and the Package workflow. Self-check: `src/main/self-check.ts`, `scripts/check-self-report.cjs`.
