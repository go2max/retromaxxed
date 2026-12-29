# 166: Find a game, last search kept, line-break names

## What it does
- The last search (letters, browse letter, console) is kept in `/dev/shm`. Leaving the app and opening "Find a game"
  again in the same start shows it again. A restart clears `/dev/shm`, so it starts empty.
- A game file with a line break in its name is left out. The results say how many.

## Files
- `handheld/screens/60-find-game.sh`: `find_state_save`, `find_state_load`, `FIND_STATE`; `find_build` skips line-break names.
- `test/handheld-find.test.ts`: "kept when left and opened again" replaces "forgotten when closed"; new tests for a
  linked or damaged state file, a line-break name, two emulator entries for one console, a card pulled out between
  opens; the timed test runs 5,000 and 10,000 games step by step.

## Decisions and why
- Starting a game is NOT built. EmulationStation's launch closes its window, runs the es_systems.cfg command with
  the game's emulator, core and governor, through a root wrapper. None of that can be tested here, and a mistake
  would run a game name as a command. The search is remembered instead.
- The issue says the filter clears when search closes. The brief was followed: it is kept for the same start.
- The state file must be a plain file; letters a to z, at most 12; browse one letter or "#"; console key kept only if
  the index still has it. Anything else starts empty.

## Timing (generated games, 10 consoles, fake root, not a handheld; each step is a whole app run)
- 5,000: first open with index built 1014 ms; first list 472 ms; console filter 448 ms; All back 447 ms; one more letter 442 ms.
- 10,000: first open 1266 ms; first list 495 ms; console filter 544 ms; All back 531 ms; one more letter 501 ms.
All under 2 s, so nothing was made faster.

## Done when (this change)
- Sections with counts; one console hides others and All brings them back; buttons only: met before, tested in
  handheld-find.test.ts. Break check: with the All branch broken, "choosing one console hides the others" fails.
- Launching and returning keeps search and filter: partly. Kept when left and opened again in the same start. Not
  kept after a game is launched, because launching is not built.
- Several thousand games responsive on a real handheld: not tested. Listed on #305.

## Not done, not tested
- Launching a game. Shoulder buttons (the app reads only the d-pad and two buttons).
- No screenshots: `dialog` is not installed here, so the menus ran through the fake dialog.
- Not run on a real handheld.

## If this breaks, look at
- `find_state_save` and `find_state_load`.
- `find_build`: the NUL-ended loop and its N note.
- `find_pick_console`: the "All consoles (" branch.
