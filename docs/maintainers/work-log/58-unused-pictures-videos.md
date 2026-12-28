# Issue 58: Unused pictures and videos

- PR: #185 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/changes.ts`, `src/core/types.ts`, `src/core/unused-media.ts`, `src/main/tools/unused-media.ts`, `src/renderer/src/History.tsx`, `src/renderer/src/tools/unused-media/tool.tsx`, `tool.css`, `test/changes.test.ts`, `test/unused-media.test.ts`

## What it does
Tool **Unused pictures and videos** (Tidy up). Lists pictures and videos no game uses, lets the person pick which to set aside, and moves them to the card's holding folder. Nothing is deleted; History can put every file back.

## Decisions and why
- `src/core/changes.ts` gains two kinds of change; existing records behave as before.
- `planFiles` sets aside plain files by path. Saves, game lists, BIOS, themes, the app's own folders, links and folders are refused with a reason.
- `applyNewFiles` adds small `.txt` or `.md` files. Undo removes each one only while it is still exactly what was written.
- History says "Remove" for undo of an added file. That is the only wording change.

## Not done or not tested
- Tests: 139 across five files pass on Linux. Not run on Windows or macOS.

## If this breaks, look at…
- Undo wording or behaviour: `src/core/changes.ts`, `src/renderer/src/History.tsx`. Which files count: `src/core/unused-media.ts`.
