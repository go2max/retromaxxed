# #349 Fill in by itself: setting up cards, backup and moving

## What it does
- **Set up my handheld** (Cards page): one start. It shows the backup place and room, then the six steps in order, then the cards. The person picks the handheld's card. The pick opens the existing move flow, which opens the first step not done.
- **Backup first:** the place (the one chosen before, else the usual one) and its free space. Room is checked against the card's full size. Not enough: the missing amount is shown, the pick is blocked, and "Choose another place" is offered.
- **Card roles:** old = the card with a system found; new = the empty one. Only from facts. Otherwise the start asks, and for two cards that look alike it shows "take one out and put it back".
- **System (step 2):** in "Do it for me", filled in when exactly one system lists the board as tested. Other systems sit under "Other systems".
- **Games card:** one card or two, from the system's own warnings; ROMS2 suggested for two.
- **Handheld model (step 5):** picked only when board and screen both match one folder; otherwise the list.
- **Practice board:** the sample card reports a labelled practice board, so the filled layout shows in a practice run.
## Decisions and why
- No new IPC channel for the start. It uses the existing backup place calls and the existing scan and move.
- Room uses the card's full size: a backup holds the card's files and there is no quick count. Safe, but it may ask for more room than a backup needs.
- An untested listing doesn't count against a tested one (a real run showed the old rule refused a correct fill).
- The practice board is a real board name, so the layout can be seen. Used only for the practice card.
## Not done
- Real-app practice walk reaches ready in both ways (steps 1-7, sample card). Not on a real card.
- "Disk 1 needs no space" now reads "has enough space for the steps still to do".
- No pick-a-real-card run (no real card here).
- Room for the backup is the plan's bytes plus a reserve; not run against a real full card.
- The Format name comes from the chosen system when there is one (ROMS2 otherwise). Not seen in the real app: the screen needs a real card in the reader.
- Steps 6 and 7 are covered by refusal tests for unknown ids and values; the real write and games copy are checked in practice only.
## Tested
- Unit tests: system-fill, set-up, backup-room, card-roles, games-card-plan, model-pick, models, move-state, help-level, help-gate, help-level-card: 116 pass. tsc passes. Build passes.
- Real app, sample card, both ways, 1080 and 640, light and dark. No page errors, no sideways overflow.
- IPC, real app: wrong card id, wrong system value, path-like folder: refused (null or unchanged). The check is in the run log.
## If this breaks, look at
- A system filled in wrongly: `decideSystemFill` in `src/core/system-fill.ts`.
- Room wrong: `neededForFilesBackup` and `roomCheck` in `src/core/backup-room.ts`; `backup:room` in `src/main/index.ts`.
- Old/new card wrong: `cardRoles` and `emptyFact` in `src/core/card-roles.ts`; the `empty` fact in `src/core/scan.ts`.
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
