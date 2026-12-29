# 42 Drag-and-drop ROM importer: finish

## What it does
Before a copy, the preview now warns when:
- the card already has the same game from another region. This is "most likely" only: the check reads names, not contents. The copy still goes ahead.
- a file with the same name is already in its console folder. It is skipped, and the card's file is left as it is.

## Files
- src/core/game-import.ts: `otherRegionWarning` and a `warning` field on each item. Name clashes give the clearer "will be skipped" reason.
- src/main/tools/game-importer.ts: `cardListing` lists each console folder once (groups are not opened). It refuses when a folder can't be read or is a link, so nothing looks clear by mistake.
- src/renderer/src/tools/game-importer/tool.tsx: shows the warning under the file.
- test/game-import.test.ts, test/game-importer-tool.test.ts: warning cases, 10,000 names, a tool run with a clash and another region.

## Decisions and why
- Title and region come from `describeName` in duplicates.ts, the same reading the duplicate finder uses. Other tags must match, so a translation is not a copy.
- Arcade and `ports` are skipped, as the duplicate finder skips them.
- The warning does not block the copy. The person sees it before pressing Copy.
- A name clash stays a refusal (skip is the default). Choosing keep both or replace is not built here.

## Not done or tested
- Checked in the unit tests and tool tests only. Not looked at in the real app.
- No real card was used.

## If this breaks, look at
`otherRegionWarning` in src/core/game-import.ts, and `cardListing` in src/main/tools/game-importer.ts.
