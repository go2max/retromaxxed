# Issue 160: Look inside hardware files and compare two

- PR: #184 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/dtb-inspect.ts`, `src/main/tools/hardware-compare.ts`, `src/renderer/src/tools/hardware-compare/tool.tsx`, `tool.css`, `test/dtb-inspect.test.ts`, `test/hardware-compare.test.ts`

## What it does
Tool **Look inside hardware files** (Check and repair). Opens device tree (DTB) files read-only, from the card's start-up partition, a backup, or a file the person picks. Shows every entry with search, a plain-words summary of screen, sound, buttons and sticks, battery and lights (not found = "Unrecognised"). Compares two files entry by entry.
Phandle number differences are hidden only where both numbers name the same node; a checkbox shows them.
A text report can be saved where the person picks; refused on the card itself.

## Decisions and why
- Reads with `walkDtb` from `src/core/dtb.ts`; `readDtb` is unchanged.
- Names must come from the current scan or backup listing; the window never sends paths.

## Not done or not tested
- Ran on Linux only, not on a handheld or with a card.
- Tests: 17 + 15 pass (synthetic board, cut-off file, damage at every byte, 10,000 entries).

## If this breaks, look at…
- Parsing or summary: `src/core/dtb-inspect.ts`. Actions and paths: `src/main/tools/hardware-compare.ts`.
