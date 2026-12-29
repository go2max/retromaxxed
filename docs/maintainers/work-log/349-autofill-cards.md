# #349 Fill in by itself: setting up cards, backup and moving

## What it does
- **Set up my handheld** (Cards page): one start. It shows the backup place and room, then the six steps in order, then the cards. The person picks the handheld's card. The pick opens the existing move flow, which opens the first step not done.
- **Backup first:** the place (the one chosen before, else the usual one) and its free space. Room is checked against the card's full size. Not enough: the missing amount is shown, the pick is blocked, and "Choose another place" is offered.
- **Card roles:** old = the card with a system found; new = the empty one. Only from facts. Otherwise the start asks, and for two cards that look alike it shows "take one out and put it back".
- **System (step 2):** in "Do it for me", filled in when exactly one system lists the board as tested. Other systems sit under "Other systems".
- **Games card:** one card or two, from the system's own warnings; ROMS2 suggested for two.
- **Handheld model (step 5):** picked only when board and screen both match one folder; otherwise the list.
- **Practice board:** the sample card reports a labelled practice board, so the filled layout shows in a practice run.

## Files
src/core/set-up.ts, backup-room.ts, card-roles.ts, games-card-plan.ts, system-fill.ts, models.ts (pickModel), src/main/move.ts, move-state.ts, src/renderer/src/setup/SetUp.tsx, move/StepSystem.tsx, App.tsx, styles.css, docs/maintainers/filling-in.md.

## Decisions and why
- No new IPC channel for the start. It uses the existing backup place calls and the existing scan and move.
- Room uses the card's full size: a backup holds the card's files and there is no quick count. Safe, but it may ask for more room than a backup needs.
- A system listed as untested doesn't count against a tested one. (A first real run showed the rule had refused a fill that was correct.)
- The practice board is a real board name, so the layout can be seen. It is used only for the practice card.

## Not done
- Games card name is not yet shown in the move's games step; the rule is tested only.
- "Empty" is not read by the scan, so card roles still ask on every run.
- Backup, room and "Set up" have no pick-a-real-card run: no real card here.

## Tested
- Unit tests: system-fill, set-up, backup-room, card-roles, games-card-plan, model-pick, models, move-state, help-level, help-gate, help-level-card: 116 pass. tsc passes. Build passes.
- Mutation: breaking the tested rule failed a test.
- Real app, sample card, both ways, 1080 and 640, light and dark: pictures in work/349. No page errors, no sideways overflow.
- IPC, real app: wrong card id, wrong system value, path-like folder: refused (null or unchanged). The check is in the run log.

## If this breaks, look at
- A system filled in wrongly: `decideSystemFill` in `src/core/system-fill.ts`.
- Room wrong: `roomCheck` in `src/core/backup-room.ts`, and `place.freeBytes` from `backup-place:status`.
- Old/new card wrong: `cardRoles` in `src/core/card-roles.ts`.
- Model picked from the screen only: `pickModel` in `src/core/models.ts`, the `board` argument from `move:model-plan`.

## Done-when (#349)
| Line | Status | Evidence |
|---|---|---|
| Normal old and new card: start to ready needs no typing except erase guards | Not met | Only the start, backup, room, system and model steps are filled; the games name is not yet shown in the games step |
| Two look-alike cards never told apart by a guess | Met | card-roles tests; take-out help |
| Every field on these pages in the docs | Met | filling-in.md parts table and set-up section |
| "Let me decide" still shows every choice | Met | system: autoFill false; real run shows the full list |
| Tests: can tell, can't tell, wrong or damaged source, changed by the person | Partly | Can tell, can't tell, damaged saved fields, changed card, person's choice kept, bad values refused |
| Main refuses wrong ids and values at each step | Partly | Real-app IPC run (bad id, bad system, bad folder) plus source tests. Not an automated Electron test in CI |
