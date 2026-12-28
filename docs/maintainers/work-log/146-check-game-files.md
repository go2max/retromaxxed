# Issue 146: Check game files (read-only)

- PR: #198 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/checksum-lists.ts`, `src/core/game-verify.ts`, `src/main/tools/verify-games.ts`, `src/renderer/src/tools/verify-games/tool.tsx`, `tool.css`, `test/checksum-lists.test.ts`, `test/game-verify.test.ts`, `test/verify-games-tool.test.ts`

## What it does
Tool **Check game files** (Check and repair). The person picks a console and a checksum list file they already have. The tool says which game files match. Read-only: no renames.
- Lists: Logiqx XML or ClrMamePro text. Read in pieces; refused above 64 MB or 200,000 entries. XML entity declarations are refused.
- Results: matches, matches under another name, not on this list, could not be read, not checked.
- Copier headers (iNES, FDS, SNES 512-byte, Atari 7800, Lynx) are skipped before hashing; the result says which way matched.
- Zips: "quick" uses the zip's own CRC and size; "full" unpacks each file in memory and checks it.

## Decisions and why
- The app ships no list and says nowhere to get one.
- "Could not be read" is kept separate from "missing" or "fine".

## Not done or not tested
- Sample zips are sparse, so all 31 showed "could not be read"; no real matches were seen.
- Windows and macOS not tested; a real read error from a failing card not tested.

## If this breaks, look at…
- List parsing: `src/core/checksum-lists.ts`. Matching and headers: `src/core/game-verify.ts`. Run `test/game-verify.test.ts`.
