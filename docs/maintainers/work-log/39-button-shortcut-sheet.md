# Issue 39: Button shortcut sheet for each firmware

- PR: #186 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/hotkey-sheet.ts`, `src/main/tools/hotkey-card.ts`, `src/renderer/src/tools/hotkey-card/tool.tsx`, `tool.css`, `data/button-shortcuts/`, `test/hotkey-sheet.test.ts`, `test/hotkey-card-tool.test.ts`

## What it does
Tool **Button shortcuts** (Handheld group). Pick the firmware (nothing is preselected, because the app cannot tell yet). Read its shortcuts and save either a one-page print layout or a phone-friendly web page. Reads nothing from the card and changes nothing on it.

## Decisions and why
- One data file per firmware in `data/button-shortcuts/`. Every shortcut names its source; nothing is marked as tested.
- Page text is escaped; the page has no links or outside resources.
- Unlisted firmware or format ids are refused before any save dialog opens.

## Not done or not tested
- Tests: 18 pass, Linux only.

## If this breaks, look at…
- Wrong shortcut: the file for that firmware in `data/button-shortcuts/`. Layout: `src/core/hotkey-sheet.ts`.
