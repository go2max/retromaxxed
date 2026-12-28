# Issue 71: Black screen helper (read only)

- PR: #187 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/black-screen.ts`, `src/core/backup.ts`, `src/main/tools/black-screen.ts`, `src/renderer/src/tools/black-screen/tool.tsx`, `black-screen.css`, `test/black-screen.test.ts`

## What it does
Tool **Black screen helper** (Check and repair). Asks two questions: what the handheld shows and does, and what changed just before it stopped. Then checks the card and gives the most likely cause, how sure it is, and which screen to use next.
Checks: whether the start-up (BOOT) partition can be read and is for another chip; whether files `boot.ini` loads are on the card; whether hardware files are there, readable, and name one screen; whether a hardware file differs from the backup.

## Decisions and why
- **Read only.** Repairs happen on existing screens: Hardware files, Backup, Logs.
- Its own small `boot.ini` check, not the one from another pull request.
- Wording: "most likely", never certain. Backup wording is conditional ("if the picture worked when you made this backup").

## Not done or not tested
- Tests: `test/black-screen.test.ts`, Linux. Full suite left to GitHub.

## If this breaks, look at…
- Cause and advice wording: `src/core/black-screen.ts`. Run `test/black-screen.test.ts`.
