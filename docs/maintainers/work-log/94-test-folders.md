# 94: Tests: keep file changes in temporary folders, and check the guard

## What it does
Adds a rule check that every test file which changes files gets its folders from the system's temporary folder. Adds a rule to CONTRIBUTING.md: each new file-changing tool comes with tests that run with `npm test` and no card.

## Files
- `test/temp-folders.test.ts`: new. Reads each test file's source. A file that calls a changing function (writeFile, mkdir, rename, rm and so on) must use tmpdir or mkdtemp, or import a helper in `test/` that does.
- `CONTRIBUTING.md`: rule 7 in "Safety rules".

## Checked by hand
- The system-drive guard test ("refuses the system drive, even on USB") fails when the guard line is removed, and passes when it is back.
- The new rule test fails when a probe file writes to a fixed path, then the probe was removed.

## Decisions
- The check reads source text, so it can't see a write that happens through a helper with an unusual name. It is a guard against mistakes, not a proof.
- No global block on writes in tests: that could break tests that rely on real temp folders.

## Not done or not tested
- The docs for how to add a fixture (issue asked for it; not written here).
- The issue's "disk image" and Windows-name cases are not added.

## If this breaks, look at
`test/temp-folders.test.ts` lists the offending file names in its failure message. Add tmpdir or use the helper in `test/saves-helpers.ts`.
