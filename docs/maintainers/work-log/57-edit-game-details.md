# Issue 57: Edit game details (one console's list)

- PR: #193 (merged into `c-/ecstatic-volta-v4po0r`)
- Files: `src/core/edit-details.ts`, `src/main/tools/edit-details.ts`, `src/renderer/src/tools/edit-details/tool.tsx`, `tool.css`, `test/edit-details.test.ts`

## What it does
Tool **Edit game details** (Games group). Choose one console, tick games, then fill in any of genre, players, year, or tick "Tidy titles". Untouched fields stay as they are.
- Preview first: before and after for each ticked game, and the total. Nothing is written yet.
- Apply writes through `applyEdits` in `src/core/changes.ts`, one ledger entry, so History can undo.
- Refused if the card changed since the preview.
- A damaged list (bad structure or not valid UTF-8) is reported and left alone.
- "Tidy titles" changes only the shown `<name>`: removes a leading number and trailing region tags like "(USA)". File names are never touched.

## Decisions and why
- Text edits only: only the bytes of changed tags move. Comments and CDATA are masked once per file.
- No shared file was changed; the tool adds its own files.

## Not done or not tested
- Not tested: Windows, macOS, a real handheld, a real card, a card removed mid-write.
- Whether ArkOS reads the written genre, players and year tags as expected has not been checked on a handheld.

## If this breaks, look at…
- Tag writing: `src/core/edit-details.ts`. Undo: `src/core/changes.ts`. Run `test/edit-details.test.ts`.
