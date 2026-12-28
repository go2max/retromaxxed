# Issue 99: Contribution and architecture guide

## What it does

Documentation only. No app code changed. It fills the gaps left after `CONTRIBUTING.md` and `docs/how-it-fits-together.md` already existed.

## Files

- `docs/code-map.md` (new): what each folder under `src/` and `handheld/` and `data/` holds, whether it can touch a card, and the six rules for touching one. Shows the path a tool's request takes.
- `docs/worked-examples.md` (new): a real console entry (`3do` in `data/consoles.json`), a real screen entry shape (`data/screens.json`), a read-only tool (`storage-space`), and how to make a pretend card with `makeSampleCard` and `makeDtb` in `src/core/sample.ts`.
- `CONTRIBUTING.md`: `node --version` check, links to the two new pages, a one-file test command, and commit message style with examples from the history. The pull request title text was not touched.

## Decisions

- Kept the existing `docs/how-it-fits-together.md` as the product-level view and wrote the code view as a separate page, so neither repeats the other.
- Used examples that exist today. Did not describe #41, #82 or #91 as features; they are not built as worked examples here.
- The screen example uses the first real key in `data/screens.json`, but says not to add made-up hashes to it. Tests use a small table instead, as `test/identify.test.ts` does.
- Commit style follows the real history (plain imperative sentence), not a `type(scope):` prefix.

## Checked

- Every file path and npm script named in the three pages exists (`npm` scripts: `dev`, `build`, `check`, `typecheck`, `test`).
- A temporary test (deleted, not committed) confirmed: `makeSampleCard` returns a `Drive`; a DTB's screen key is the SHA-256 of the panel-init bytes including the final zero byte; `readScreens` skips entries without `models` and lowercases keys; `consoleInfo` matches case-insensitively.

## Not done or not tested

- "Someone new follows the guide on a clean machine" is not verified. Nobody has run it on a fresh machine.
- "Add a test DTB entry using only the guide" is not verified by a person.
- No screen was changed, so no screenshots were taken.

## If this breaks, look at

- A path or command in the docs: run `ls` on it, or `node -p 'Object.keys(require("./package.json").scripts)'`.
- A new screen or console not showing: `readScreens` in `src/core/screens.ts` and `readTable` in `src/core/consoles.ts`. Both skip bad entries quietly.
- The pretend card: `makeSampleCard` in `src/core/sample.ts`.
