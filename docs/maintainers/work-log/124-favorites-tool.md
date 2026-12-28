# Issue 124: Favorites tool

- PR: #180 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/favorites.ts`, `src/main/tools/favorites.ts`, `src/renderer/src/tools/favorites/tool.tsx`, `test/favorites.test.ts`

## What it does
Tool **Favorites** (Games group). Lists every favorite on the card in one list, grouped by console. The owner unticks games one at a time, by console, or all at once, previews, then saves. Saving clears the favorite mark and removes repeated entries for the same game, keeping the one with more details. Game files are never touched. One step that History can undo.

## Decisions and why
- A damaged `gamelist.xml` is reported and left unchanged.
- Games it cleared are remembered in the card's computer folder. When the tool opens, it reports any cleared game that is a favorite again. Not reported once the change is undone.
- The window takes ids and choices only and checks every argument.

## Not done or not tested
- Sample card has no favorites, so only the empty state was seen in the app. The populated list was not looked at.
- Tests: `test/favorites.test.ts`, Linux.

## If this breaks, look at…
- Changes or undo: `src/core/favorites.ts`. Window checks: `src/main/tools/favorites.ts`.
