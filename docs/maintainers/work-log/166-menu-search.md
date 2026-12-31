# 166 Menu search grouped by console (upstream patch)

**What it does.** Quick search in the handheld's menu (EmulationStation fork, upstream C++) now shows a list of the consoles that have a match, each with its count. Choosing one opens that console's results. "All games" opens the flat list as before. With no match it says so and offers "Search again" and "Show all games".

**Files.**
- `docs/maintainers/upstream/es-search-by-console.patch`: the change, against upstream `189b9f8`.
- `es-app/src/SearchByConsole.h` (inside the patch): counts, totals, consoles with a match, next match with wrap. No GUI types.
- `es-app/src/views/SystemView.cpp` and `.h` (inside the patch).
- `docs/maintainers/upstream/tests/search-by-console-test.cpp`: standalone test.
- `docs/maintainers/upstream/README.md`, section 2: before, after, tests, words for the owner.

**Decisions and why.**
- One row per console, not headings inside one list. Headings would need every list view (flat, grid, base class) to draw and skip them. That is more than a small change.
- Choosing a console reuses that console's own list with the existing text filter. No change to the filter index.
- The counts use the same filter as the list (`FileFilterIndex::showFile`), so a count matches what the player then sees.
- The picker is removed on the UI thread after its own input finishes, so it is never deleted inside its own call.

**Not done.** Shoulder buttons move 6 rows (the menu's existing behaviour), not console to console. No "start in this console" from inside a console. The search is not remembered when a game is launched and the player returns. Running a search resets each console's own filters, as the all-games search already did.

**Not tested.** No full build (needs `go2`, only on the handheld). No real handheld, no themes, no several thousand games. The screen was read, not pressed. What was run: the standalone test (all pass; a break check fails five checks), a syntax check of the two changed files on the base with both patches, and `git apply` of both patches in either order.

**Pull request text.** Not opened (owner's rule). Summary: as in section 2 of the README. Tested: standalone test, syntax check, apply check. Not tested: as above.

**If this breaks, look at** `SystemView::showSearchResults` (the counts and the picker rows) and `closeThen` (the removal of the picker). The grouping rules are in `SearchByConsole.h`; a wrong step or count shows in `search-by-console-test.cpp`.
