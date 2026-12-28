# Issue 43: Unpack zipped games

- PR: #208 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/archives.ts`, `src/core/changes.ts`, `src/core/ledger.ts`, `src/core/os-image.ts`, `src/main/tools/unpack-games.ts`, `src/renderer/src/tools/unpack-games/tool.tsx`, `tool.css`, `test/unpack-games.test.ts`

## What it does
Tool **Unpack zipped games** (Games group). Finds `.zip` and `.7z` archives the console cannot read, lists what is inside, and unpacks the ones whose files the console accepts. First case: a zipped PSP game (PSP takes the `.iso` inside).

## Decisions and why
- Offered only when the console rejects the archive's type and every file inside is one it accepts.
- Arcade, MAME, CPS, Neo Geo (incl. Neo Geo CD), arcade-marked consoles, ScummVM, DOS and ports folders are never offered.
- Zip is read with yauzl. 7z is read by the bundled 7-Zip helper, which writes to standard output, never straight onto the card.
- Names with absolute paths, `..`, drive letters, backslashes, links, or names Windows/FAT cannot hold are refused.
- Writes go through `src/core/changes.ts`, so History can undo.

## Not done or not tested
- Tests: `test/unpack-games.test.ts`, 56 cases, Linux.
- The handheld check (zipped PSP game showing under PSP) is still open: no handheld was available.

## If this breaks, look at…
- Wrong archives offered: the console rules in `src/core/archives.ts`.
- Undo or partial unpacks: `src/core/changes.ts`, `src/core/ledger.ts`.
