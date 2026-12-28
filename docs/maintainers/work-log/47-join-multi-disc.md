# Issue 47: Join multi-disc games into one playlist each

- PR: #192 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/disc-playlists.ts`, `src/main/tools/disc-playlists.ts`, `src/renderer/src/tools/disc-playlists/tool.tsx`, `tool.css`, `test/disc-playlists.test.ts`

## What it does
Tool **Join multi-disc games** (Games group). Finds games split over numbered discs (`(Disc 1)`, `(Disc 2)`) in consoles whose folder accepts `.m3u`. Shows each playlist with its disc order, and writes one `.m3u` per set when the person picks it.

## Decisions and why
- Strict grouping: offered only when discs are numbered 1 to N in one folder, the same file type, and share a name apart from the disc number.
- Gaps, mixed types, duplicate disc numbers and one game in two folders go under "Check these" and are never chosen.
- An existing `.m3u` is never replaced. A correct one is reported as done; a broken one is reported and left alone.
- Writes go through `applyEdits` in `src/core/changes.ts` (unchanged), so History can undo.

## Not done or not tested
- Tests: `test/disc-playlists.test.ts`, 19 tests, Linux only.
- Not tested on a handheld.

## If this breaks, look at…
- Grouping rules: `src/core/disc-playlists.ts`. Run `test/disc-playlists.test.ts`.
