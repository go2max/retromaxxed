# Issue 75: What's using the space

- PR: #179 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/storage-space.ts`, `src/core/treemap.ts`, `src/main/tools/storage-space.ts`, `src/renderer/src/tools/storage-space/tool.tsx`, `tool.css`, `test/storage-space.test.ts`, `test/treemap.test.ts`

## What it does
Tool **What's using the space** (Tidy up). Reads a card's games folder, or a folder chosen on the computer, and shows how much space each console and file type uses. A treemap sits beside a sorted list with the same numbers; clicking a console lists its largest files. Read only. Links are not followed.
Games the app set aside in `.rk3326-studio` appear as their own item, with a note that they can be put back from History.

## Decisions and why
- Squarified layout, with small items grouped as "Everything else".
- The window gets no paths; the two actions (card, folder) take ids only.

## Not done or not tested
- Tests: 18 pass, Linux. Build checked: window bundle does not pull in Node file modules.
- Not tried: a real handheld card, a card removed mid-scan, a folder chosen on the computer, "By type" mode, keyboard-only use.
- Windows and macOS not run.

## If this breaks, look at…
- Numbers: `src/core/storage-space.ts`. Layout: `src/core/treemap.ts`. Run `test/storage-space.test.ts`.
