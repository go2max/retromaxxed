# 168 Advanced filters for the games list

**What it does.** Adds a "More filters" panel to the Games tab. Filters on: console, own tags, region, file type,
genre, developer, publisher, year from-to, players, rating, last played, play count, size, favourite, hidden, has or
lacks (save, picture, description, gamelist entry, and detail fields), and words (names only, or names and details).
Different filters narrow; values inside one filter widen. Active filters show as removable chips with Clear all and a
count. A no-match result names the one filter to loosen. Filters can be saved on this computer, renamed and deleted.
A filtered list can become a collection through the Collections tool.

**Files.** `src/core/game-filter.ts` (pure matching, checks from the window, labels, loosen hint, value readers),
`src/core/game-facts.ts` (reads gamelist and own tags per game), `src/core/saved-filters.ts`,
`src/core/edit-details.ts` (more gamelist fields; decoded file-name keys), `src/core/search.ts` (optional `allowed` ids),
`src/main/tools/game-filter.ts`, `src/main/tools/saved-filters.ts`, `src/renderer/src/useGameFilters.ts`,
`src/renderer/src/games/` (FilterPanel, SavedFilters, CollectionFromFilter, filters.css), `src/renderer/src/Games.tsx`,
`src/renderer/src/useGames.ts`. Tests: `test/game-filter.test.ts`, `test/game-filter-tool.test.ts`,
`test/game-facts.test.ts`, `test/saved-filters.test.ts`.

**Decisions.**
- Missing data never matches "less than" and never counts as 0. Unknown (unreadable list, odd year such as "199X")
  matches nothing, including "lacks".
- `read` and `match` are one tool, and a call cancels the other. So the window only matches after a read has answered.
  Saved filters are a separate tool for the same reason.
- Only ids, counts and short labels reach the window. Matching runs in the main process.
- The gamelist reader now also keys entries by the decoded file name, so "&amp;" in a list finds the real file. This
  also changes the Tag rules reader, which now finds those games too.

**Not done.**
- The title or code inside game files: no reader for it exists, so names-and-details does not look there.
- "Picture" means the gamelist names a picture. It does not check that the file exists.
- Not run on a Windows machine. Not run against a 10,000-game real card; the speed test uses 10,000 facts in memory.
- Keyboard and screen-reader use not checked by hand; only native controls are used.
- Version and translation are searched only through the name text, not as their own filters.

**Tests.** 44 tests in game-filter, 7 in the tool, 9 in game-facts (real folder: damaged list, odd year, sub-folder,
abort), 7 in saved-filters, plus the existing search, edit-details, tag-rules, game-tags and collections tests. One
rule was broken on purpose (year range end) and the test failed; the rule was restored.

**Screens.** Checked in the app on the sample card: panel, chips, no-match hint, 640 and 1080 wide, light and dark.

**If this breaks, look at.** `matchGame` and `missing`/`unknown` handling in `src/core/game-filter.ts`; `readFacts`
in `src/core/game-facts.ts`; the stale check and read/match ordering in `src/renderer/src/useGameFilters.ts`.
