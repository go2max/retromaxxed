# #349 Fill in by itself: cards, backup and moving (part: step 2, the system)

## What it does
In "Do it for me", step 2 of Move to a new system fills in the system when the app can tell: the card's board is known, and exactly one maintained system lists that board as confirmed and tested. The choice says where it came from ("From this card: its board is …") and the other systems sit under "Other systems". In "Let me decide" nothing is filled in and the list is as before.

## Files
- `src/core/system-fill.ts`: the rule (`decideSystemFill`). Pure. It takes `autoFill` as a boolean, so core never reads the answer.
- `src/main/move.ts`: `move:fill-system`. The window sends only the card id. The main process reads the board, the saved choice and the answer, then decides.
- `src/main/move-state.ts`: optional `systemFrom` (the board a choice was filled from). Older saved flows read as "chosen by the person".
- `src/preload/index.ts`, `src/renderer/src/move/useMove.ts`: one call, `fillSystem`.
- `src/renderer/src/move/StepSystem.tsx`: the filled-in layout and the "Other systems" fold.
- `test/system-fill.test.ts`: 16 tests. `docs/maintainers/filling-in.md`: the rule, the parts table and the field inventory row.

## Decisions and why
- Only one fill: the system. Backup, room check, card roles and the one "Set up my handheld" start are not built (see below).
- Filled-in choices are stored in the move state (not only shown), so the step can continue later. They are cleared when the board changes.
- A choice the person made is never replaced: `systemFrom` is null for it.
- Untested-only or two-system matches are not filled in. Asking is safer than picking.
- The practice card has no board by design (`move.ts`, the `board:` line). So the sample card always asks. The filled layout can only be seen on a real card.

## Tested
- `npx tsc --noEmit`: passes. `npm run build`: passes.
- `test/system-fill.test.ts`, `move-state`, `help-level`, `help-gate`: 50 pass.
- Mutation: removing the "tested" check made one test fail. Restored.
- Real app, sample card, step 2, both ways, 1080 and 640, light and dark (`work/349/*.png`). No page errors, no sideways overflow. The sample card says it can't tell which board it is for, so nothing is filled in either way.

## Not tested or not done
- The filled layout was not seen in the real app: no real card here. Only unit tests cover it.
- A main-process test that calls the IPC handler: needs Electron. Covered instead by a source check (the handler takes only the card id) and by the decision tests.
- Typed-value test: step 2 has no typed field, so only "a person's choice is kept" is tested.
- Not built from the issue: backup first, room check, card roles, the games card's name, the handheld model, and "Set up my handheld". These are still typed.
- The answer page is not on this branch, so the runs wrote `help-level.json` by hand.

## If this breaks, look at
- Step 2 fills in the wrong system: `decideSystemFill` in `src/core/system-fill.ts`, then `suggestSystems` in `src/core/systems.ts`.
- A chosen system disappears on reopen: `systemFrom` in `src/main/move-state.ts`, and the clear branch in `move:fill-system`.
- "Chosen for you" shows in "Let me decide": `filledOption` in `StepSystem.tsx` (it needs `level === 'auto'`).

## Done-when (#349)
| Line | Status | Test or evidence |
|---|---|---|
| Normal old card and new one: start to ready needs no typing except erase guards | Not met | Only step 2 is filled in |
| Two look-alike cards never told apart by a guess | Not changed here | Existing `pairCards` rules, untouched |
| Every field on these pages is in the docs | Met for step 2 | `filling-in.md`, StepSystem row and rule |
| "Let me decide" still shows every choice | Met for step 2 | `decideSystemFill` with `autoFill: false`; real run |
| Tests: can tell, can't tell, wrong or damaged source, changed by the person | Partly | Can tell, can't tell, damaged saved field, changed card, person's choice kept |
| Main refuses a wrong value whatever the window sends | Partly | Source test: handler takes only the card id; decision is in main |
