# Issue 44: Remove numbers from titles

- PR: #194 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/gamelist-edit.ts`, `src/core/numeric-prefixes.ts`, `src/main/tools/numeric-prefixes.ts`, `src/renderer/src/tools/numeric-prefixes/tool.tsx`, `tool.css`, `test/numeric-prefixes.test.ts`

## What it does
Tool **Remove numbers from titles** (Tidy up). Takes the number off the start of shown titles such as `0001 - ` or `12.` in each console folder. Only the shown title in `gamelist.xml` changes. File names, saves and artwork stay as they are.

## Decisions and why
- A folder changes only when most games use one numbering style (`dash`, `dot`, zero-padded with space) that runs mostly in order. Arcade folders are never changed.
- A game changes only when its shown title starts with the same number in the same style. Only that number is removed.
- A scraped title without the number (e.g. "Super Mario Bros. 3") is left out of the list.
- Games with no `<name>` are left out.

## Not done or not tested
- Tests: numeric-prefixes, gamelist-edit, changes, game-fix, flash-helper: 159 pass on Linux.
- Timing check with 9,999 games is a sanity check, not a benchmark.

## If this breaks, look at…
- Wrong number removed: `src/core/numeric-prefixes.ts`. Writing the list: `src/core/gamelist-edit.ts`. Run `test/numeric-prefixes.test.ts`.
