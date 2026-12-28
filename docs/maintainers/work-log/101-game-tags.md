# Issue 101: Game tags

- PR: #201 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `docs/handheld-helper.md`, `src/core/game-tags.ts`, `src/main/tools/tags.ts`, `src/renderer/src/tools/tags/tool.tsx`, `tool.css`, `test/game-tags.test.ts`

## What it does
Tool **Game tags** (Games group). Tags are the owner's own labels (Co-op, Beaten, Kids, To play, or any name). Stored in one file on the games partition, so they travel with the card.
- Create, rename, recolour (eight fixed colours, always shown with their name), merge (no duplicates), delete.
- Add or remove tags on one or many games.
- A game list with search, console filter and tag filter (any or all).
- Games whose file is missing are listed with likely matches by name, to reconnect or drop.

## Decisions and why
- Unknown fields are kept on write; a stale version is refused.
- A 200-tag limit.
- Undo gives back byte-identical files.

## Not done or not tested
- **The handheld does not read the file yet.** That is issue #103.
- Tests: `test/game-tags.test.ts`, 32 tests, Linux.

## If this breaks, look at…
- Tag file parsing or save: `src/core/game-tags.ts`. Screen: `src/renderer/src/tools/tags/tool.tsx`. Run `test/game-tags.test.ts`.
