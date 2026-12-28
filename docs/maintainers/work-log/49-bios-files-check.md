# Issue 49: BIOS files check

- PR: #181 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/bios-check.ts`, `src/main/tools/bios-check.ts`, `src/renderer/src/tools/bios-check/tool.tsx`, `data/bios-details.json`, `test/bios-check.test.ts`

## What it does
Tool **BIOS files** (Check and repair). Looks at the `bios` folder on the games partition. For consoles in `data/bios-details.json` it says whether each file is correct, a version not on the list, in the wrong place or with the wrong name, missing, or optional and not there. Names the cores that use each file. Only reads; nothing is downloaded or linked.

## Decisions and why
- Checksums only where a source states them. Each cites a libretro docs page (`docs/library/<core>.md`).
- No source gives a checksum: reported as "present, version not checked".
- Neo Geo `neogeo.zip` has no checksum; files inside it are not checked.

## Not done or not tested
- Tests: 16 pass, Linux, with made-up files and test checksums.

## If this breaks, look at…
- A checksum that looks wrong: check the cited page, then `data/bios-details.json`. Logic: `src/core/bios-check.ts`.
