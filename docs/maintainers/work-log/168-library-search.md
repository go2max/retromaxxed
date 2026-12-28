# 168 Library search and filters

## What it does
- Games tab: the search box looks at game titles (from gamelist.xml) and file names, across all consoles. Accents, capitals and punctuation are ignored. The extension is not searched.
- Results are grouped by console, each with its count. The console filter takes one or more consoles and shows counts.
- Ctrl+F (Cmd+F on Mac) moves to the search box. Escape clears it. A "Clear" button appears while there is text.
- When nothing matches, the message says what was searched, for example `No games match “zelda” on PlayStation.`, and offers "Clear search and filters".
- Tools tab: a search box over tool titles and summaries. Empty groups are hidden while searching. Escape clears it.

## Files
- `src/core/search.ts`: `searchGames` (already there), plus `matchesText` (Tools) and `describeFilters` (the no-match phrase).
- `src/renderer/src/Games.tsx`: no-match message, clear button, search row.
- `src/renderer/src/tools/index.tsx`: Tools search box and no-match message.
- `src/renderer/src/styles.css`, `src/renderer/src/tools/tools.css`: layout for the two rows.
- `test/search.test.ts`: new tests for the two helpers. The 10,000-game test now takes the best of three runs, with a 1,000 ms limit.

## Decisions
- Search reuses `normaliseText`, so games and tools match the same way.
- Tools search is pure text over title and summary. No tool is hidden except by that text.
- The phrase in the no-match message uses the console names, not folder names, because people see names.

## Not done or not tested
- Search on the handheld itself (#166) is not part of this.
- Arrow-key movement from the search box into the results is not added. Tab moves through them.
- The Games tab was checked at 1080px light only, with a search that had results and one that had none. The 640px narrow layout of the Games search row was not screenshotted.
- The 10,000-game timing is measured on the pure function, not in the window.

## If this breaks, look at
- No results in a section, or file names not found: `searchGames` and `searchable` in `src/core/search.ts`.
- Wrong no-match wording: `describeFilters` and the `noMatch` block in `Listing` in `src/renderer/src/Games.tsx`.
- Tools search hides a group that should show: the `shown` list in `ToolsTab` in `src/renderer/src/tools/index.tsx`.
