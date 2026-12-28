# Issue 25: Card writer and bring-over work on Windows

- PR: #191 (merged into `c-/ecstatic-volta-v4po0r`). Refs #25, #26, #129.
- Files: `scripts/try-flash-loop.mjs`, `src/core/backup.ts`, `src/core/bring-over.ts`, `src/core/flash/check.ts`, `src/core/flash/helper-run.ts`, `src/core/flash/index.ts`, `src/core/flash/job.ts`, `src/core/real-path.ts`, and tests `test/flash*.test.ts`, `test/bring-over.test.ts`, `test/backup.test.ts`, `test/play.test.ts`

## What it does
- Flash tests use the OS temp folder (real path). No scratch paths remain.
- Flash tests use the computer's own platform. On Windows the full flow runs with the Windows drive id, the `E:\` mount and the Windows declined marker. Skipped tests name their reason.
- Job folder and file modes follow the computer the code runs on.
- Folders that do not exist yet are compared by real path (links, Windows short names, letter case) in bring-over, backup and flash checks. A folder on a card is refused on Windows.
- Bring-over copies small files (under 1 MB) eight at a time. Saves, then BIOS, then the rest.

## Decisions and why

## Not done or not tested
- Here (Linux, Node 22): listed flash, bring-over, backup tests pass; `tsc` clean; `build` passes. `scripts/try-flash-loop.mjs` ran on a loop device (exit 0). sfdisk not installed, so that check was skipped.
- Windows and macOS: not run here (GitHub).

## If this breaks, look at…
- Windows drive or path checks: `src/core/real-path.ts`, `src/core/flash/check.ts`. Copy: `src/core/bring-over.ts`.
