# Issue 60: Export your game list (CSV and web page)

- PR: #183 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/library-export.ts`, `src/main/tools/library-export.ts`, `src/renderer/src/tools/library-export/tool.tsx`, `test/library-export.test.ts`

## What it does
Tool **Export your game list** (Games group). Lists every game on the card and saves one file the person chooses: a CSV for a spreadsheet, or one searchable HTML page that works offline. The card is only read.

## Decisions and why
- Save location is chosen by the person through the save dialog.
- The HTML page is self-contained, so it works offline.

## Not done or not tested
- Tested on the sample card and a generated card. Not on a real handheld card.
- Excel, LibreOffice or Numbers opening the CSV not tested (only parsed as text).
- Windows and macOS not run. Save dialog tested with a fake dialog only.

## If this breaks, look at…
- Columns or the page: `src/core/library-export.ts`. Run `test/library-export.test.ts`.
