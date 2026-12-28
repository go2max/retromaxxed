# Issue 147: Check arcade games

- PR: #197 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/arcade-sets.ts`, `src/core/set-list.ts`, `src/main/tools/arcade-sets.ts`, `src/renderer/src/tools/arcade-sets/tool.tsx`, `tool.css`, `test/arcade-sets.test.ts`

## What it does
Tool **Check arcade games** (Tools tab). Explains why an arcade or Neo Geo game may not start: a missing parent or BIOS file (named), files that differ from the list for the emulator's version, or a game the list does not have.
The person chooses a list (Logiqx XML, MAME XML or clrmamepro text) made for their emulator's exact version. Each zip's names, sizes and CRCs are compared. Zips are never unpacked.

## Decisions and why
- Read-only: no `context.change` or `context.record`, so History has nothing to undo.
- Results grouped plainly: Complete, Needs another file, Wrong version, Not on this list, Couldn't be read, Can't be judged without a list.
- Always shows which list was used, and that a mismatch may just mean a different version.

## Not done or not tested
- Results view with real data not tested (native file dialog cannot be driven by automation). No real handheld.
- Symlinks inside arcade folders are skipped and not reported; no test covers this.
- Windows and macOS left to GitHub.

## If this breaks, look at…
- Grouping: `src/core/arcade-sets.ts`. List parsing: `src/core/set-list.ts`. Run `test/arcade-sets.test.ts`.
