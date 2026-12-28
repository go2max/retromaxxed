# Issue 73: Start-up files check

- PR: #182 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/start-up-check.ts`, `src/main/tools/start-up-check.ts`, `src/renderer/src/tools/start-up-check/tool.tsx`, `tool.css`, `test/start-up-check.test.ts`

## What it does
Tool **Start-up files** (Check and repair). Reads `boot.ini`, `extlinux/extlinux.conf` and `boot.scr` from the start-up partition, or one file or folder the person chooses. Lists what is present, finds every kernel and hardware file they load, and reports problems with line numbers in plain words. Read only; links are not followed.
- `boot.ini`: `load` lines, `setenv` (quotes; variables used before set), `booti`/`bootm`/`bootz`. Other commands are listed as "not checked", not as errors.
- Missing, empty or non-hardware `.dtb` files are errors. A missing kernel is an error on the card, but only a note in a folder the person chose.
- CRLF or mixed line endings are a **warning**.

## Decisions and why
- Commands the check does not know are listed as "not checked", not as errors.

## Not done or not tested
- Tests: 37 pass, 1 skipped (unreadable-file case, skipped as root or on Windows).
- Symlink cases run only where the computer allows links.

## If this breaks, look at…
- Rules and messages: `src/core/start-up-check.ts`. Run `test/start-up-check.test.ts`.
